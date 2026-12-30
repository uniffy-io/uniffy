import { useCallback, useEffect, useMemo, useState, useRef } from "react";
import {
  DotsThreeVertical,
  ShieldCheck,
  ShieldSlash,
  User,
  Trash,
  HardDrives,
  IdentificationCard,
  Wallet,
  UserPlus,
} from "@phosphor-icons/react";
import { createClient } from "@connectrpc/connect";
import { useNavigate } from "react-router-dom";
import { toast } from "sonner";
import { useOrgMembers } from "@/features/admin/hooks/useAdminHooks";
import { MEMBER_ROSTER_PAGE_SIZE } from "@/features/admin/store/adminThunks";
import { OrganizationRole } from "@uniffy/proto/common/v1/common_pb";
import { AuthService } from "@uniffy/proto/auth/v1/auth_pb";
import { unaryTransport } from "@/config/api";
import type { SerializedMemberInfo } from "@/features/admin/store/adminSlice";
import { useAppSelector } from "@/app/hooks";
import { SearchField } from "@/components/ui/search-field";
import { StatGrid, StatTile } from "@/components/ui/stat-tile";
import { PageHeader, PageContainer } from "@/components/ui/page";
import { Select, type SelectOption } from "@/components/ui/select";
import { Button } from "@/components/ui/button";
import { ActionMenu, ActionMenuItem, ActionMenuSeparator } from "@/components/ui/action-menu";
import { TablePagination } from "@/components/ui/table-pagination";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { ReasonDialog } from "@/components/ui/reason-dialog";
import { friendlyErrorMessage } from "@/config";
import { mfaClient } from "@/features/mfa/api/mfaApi";
import { MemberAgentQuotaDialog } from "@/features/admin/components/members/MemberAgentQuotaDialog";
import { MemberProfileDialog } from "@/features/admin/components/members/MemberProfileDialog";
import { SubjectAvatarById } from "@/components/subject";
import { InviteMemberDialog } from "@/features/admin/components/members/InviteMemberDialog";
import { InvitationsTable } from "@/features/admin/components/members/InvitationsTable";
import { Notice } from "@/components/ui/notice";
import { SeatUsageSummary } from "@/features/billing/components/SeatUsageSummary";
import { useBillingSummary } from "@/features/billing/hooks/useBilling";
import { BILLING_PATH } from "@/features/billing/utils/paths";
import { FREE_PLAN_ID } from "@/features/billing/types/billing";
import { isOverMemberLimit } from "@/features/billing/utils/subscription";
import { useRefreshOnReturn } from "@/shared/hooks/useRefreshOnReturn";
import {
  Table,
  TableHeader,
  TableBody,
  TableRow,
  TableHead,
  TableCell,
  TableLoading,
  TableEmpty,
} from "@/components/ui/table";

const ROLE_OPTIONS: SelectOption<number>[] = [
  { value: OrganizationRole.ADMIN, label: "Admin" },
  { value: OrganizationRole.MEMBER, label: "Member" },
];

const ROLE_FILTER_OPTIONS: SelectOption<string>[] = [
  { value: "", label: "All roles" },
  { value: String(OrganizationRole.OWNER), label: "Owners" },
  { value: String(OrganizationRole.ADMIN), label: "Admins" },
  { value: String(OrganizationRole.MEMBER), label: "Members" },
];

interface MemberRowProps {
  member: SerializedMemberInfo;
  currentUserId: string | undefined;
  organizationId: string | null;
  onUpdateRole: (userId: string, role: number) => Promise<void>;
  onRemove: (userId: string) => Promise<void>;
  onInvalidateCaches: (userId: string, displayName: string) => Promise<void>;
}

function MemberRow({
  member,
  currentUserId,
  organizationId,
  onUpdateRole,
  onRemove,
  onInvalidateCaches,
}: MemberRowProps) {
  const menuButtonRef = useRef<HTMLButtonElement>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [updating, setUpdating] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [invalidatingCaches, setInvalidatingCaches] = useState(false);
  const [showRemoveConfirm, setShowRemoveConfirm] = useState(false);
  const [showInvalidateCachesConfirm, setShowInvalidateCachesConfirm] = useState(false);
  const [showQuotaDialog, setShowQuotaDialog] = useState(false);
  const [showProfileDialog, setShowProfileDialog] = useState(false);
  const [showMfaResetDialog, setShowMfaResetDialog] = useState(false);
  const [mfaResetting, setMfaResetting] = useState(false);

  const handleMfaReset = async (reason: string) => {
    if (!organizationId) return;
    setMfaResetting(true);
    try {
      await mfaClient.adminResetMfa({
        organizationId,
        targetUserId: member.userId,
        reason,
      });
      toast.success(
        `Two factor reset for ${member.displayName}. They will be signed out and prompted to enrol again.`,
      );
      setShowMfaResetDialog(false);
    } catch (err) {
      const raw = err instanceof Error ? err.message : "Failed to reset MFA";
      toast.error(friendlyErrorMessage(raw) || raw);
    } finally {
      setMfaResetting(false);
    }
  };

  const isCurrentUser = member.userId === currentUserId;
  const isOwner = member.role === OrganizationRole.OWNER;
  // A locked account keeps its membership, so the row reads from both flags.
  const canSignIn = member.isActive && member.accountActive;

  const handleRoleChange = async (newRole: number) => {
    if (newRole === member.role) return;
    setUpdating(true);
    try {
      await onUpdateRole(member.userId, newRole);
    } finally {
      setUpdating(false);
    }
  };

  const openFromMenu = (show: (value: boolean) => void) => {
    setMenuOpen(false);
    show(true);
  };

  const handleInvalidateCaches = async () => {
    setInvalidatingCaches(true);
    try {
      await onInvalidateCaches(member.userId, member.displayName);
      setShowInvalidateCachesConfirm(false);
    } catch (err) {
      const raw = err instanceof Error ? err.message : "Failed to invalidate caches";
      toast.error(friendlyErrorMessage(raw) || raw);
    } finally {
      setInvalidatingCaches(false);
    }
  };

  const handleRemoveConfirm = async () => {
    setRemoving(true);
    try {
      await onRemove(member.userId);
      setShowRemoveConfirm(false);
    } catch {
      setRemoving(false);
    }
  };

  const getRoleBadgeStyle = (role: number) => {
    switch (role) {
      case OrganizationRole.OWNER:
        return "bg-gradient-to-r from-amber-100 to-amber-200 text-amber-700 dark:from-amber-950 dark:to-amber-900 dark:text-amber-300";
      case OrganizationRole.ADMIN:
        return "bg-gradient-to-r from-blue-100 to-blue-200 text-blue-700 dark:from-blue-950 dark:to-blue-900 dark:text-blue-300";
      default:
        return "bg-muted text-muted-foreground";
    }
  };

  return (
    <>
      <TableRow className={removing ? "opacity-50" : ""}>
        <TableCell>
          <div className="flex items-center gap-3">
            <SubjectAvatarById
              userId={member.userId}
              displayName={member.displayName}
              avatarUrl={member.avatarUrl || undefined}
              size="lg"
            />
            <div>
              <div className="flex items-center gap-2">
                <p className="font-semibold text-foreground">{member.displayName}</p>
                {isCurrentUser && <span className="text-xs text-muted-foreground">(you)</span>}
              </div>
              <p className="text-xs text-muted-foreground">{member.email}</p>
            </div>
          </div>
        </TableCell>

        <TableCell align="center">
          {isOwner ? (
            <span
              className={`
                                inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-semibold
                                ${getRoleBadgeStyle(member.role)}
                            `}
            >
              <ShieldCheck size={14} weight="fill" />
              Owner
            </span>
          ) : (
            <Select
              value={member.role}
              onChange={handleRoleChange}
              options={ROLE_OPTIONS}
              disabled={updating || isCurrentUser}
              size="sm"
            />
          )}
        </TableCell>

        <TableCell align="center" className="hidden sm:table-cell">
          <span
            className="text-xs font-medium"
            style={canSignIn ? { color: "var(--status-success)" } : undefined}
          >
            {canSignIn ? "Active" : "Inactive"}
          </span>
        </TableCell>

        <TableCell align="right">
          <Button
            ref={menuButtonRef}
            variant="ghost"
            size="icon"
            onClick={() => setMenuOpen((open) => !open)}
            aria-label={`Actions for ${member.displayName}`}
            aria-expanded={menuOpen}
          >
            <DotsThreeVertical size={16} weight="bold" />
          </Button>
          <ActionMenu
            open={menuOpen}
            onClose={() => setMenuOpen(false)}
            triggerRef={menuButtonRef}
            label={member.displayName}
            className="w-72"
          >
            <ActionMenuItem onClick={() => openFromMenu(setShowProfileDialog)}>
              <IdentificationCard size={16} /> Edit profile
            </ActionMenuItem>
            {!isOwner && !isCurrentUser && (
              <>
                <ActionMenuItem onClick={() => openFromMenu(setShowQuotaDialog)}>
                  <Wallet size={16} /> Set agent spend quota
                </ActionMenuItem>
                <ActionMenuItem onClick={() => openFromMenu(setShowInvalidateCachesConfirm)}>
                  <HardDrives size={16} /> Invalidate local caches
                </ActionMenuItem>
                <ActionMenuItem onClick={() => openFromMenu(setShowMfaResetDialog)}>
                  <ShieldSlash size={16} /> Reset two factor authentication
                </ActionMenuItem>
                <ActionMenuSeparator />
                <ActionMenuItem destructive onClick={() => openFromMenu(setShowRemoveConfirm)}>
                  <Trash size={16} /> Remove from organization
                </ActionMenuItem>
              </>
            )}
          </ActionMenu>
        </TableCell>
      </TableRow>

      <ConfirmDialog
        isOpen={showRemoveConfirm}
        onClose={() => setShowRemoveConfirm(false)}
        onConfirm={handleRemoveConfirm}
        title="Remove member"
        message={`Are you sure you want to remove ${member.displayName} from the organization? They will lose access to all content.`}
        confirmLabel="Remove"
        variant="danger"
        loading={removing}
      />

      <ConfirmDialog
        isOpen={showInvalidateCachesConfirm}
        onClose={() => setShowInvalidateCachesConfirm(false)}
        onConfirm={handleInvalidateCaches}
        title="Invalidate local caches"
        message={`This clears what the devices of ${member.displayName} have cached of this organization. Data of their other organizations stays. Open devices clear at once, others when they next connect. Edits a device has not synced yet are lost.`}
        confirmLabel="Invalidate"
        variant="danger"
        loading={invalidatingCaches}
      />

      <ReasonDialog
        isOpen={showMfaResetDialog}
        onClose={() => setShowMfaResetDialog(false)}
        onConfirm={handleMfaReset}
        title="Reset two factor authentication"
        description={
          <>
            This disables MFA on <strong>{member.email}</strong>, kills every active session, and
            sends them an out of band email if mail is configured. They will be guided through fresh
            enrollment on the next sign in.
          </>
        }
        reasonPlaceholder="Why are you resetting their MFA?"
        confirmLabel="Reset"
        variant="danger"
        loading={mfaResetting}
      />

      <MemberAgentQuotaDialog
        open={showQuotaDialog}
        userId={showQuotaDialog ? member.userId : null}
        displayName={member.displayName}
        onClose={() => setShowQuotaDialog(false)}
      />

      {showProfileDialog && (
        <MemberProfileDialog
          userId={member.userId}
          displayName={member.displayName}
          onClose={() => setShowProfileDialog(false)}
        />
      )}
    </>
  );
}

export function MembersSection() {
  const currentUser = useAppSelector((state) => state.auth.user);
  const organizationId = useAppSelector((state) => state.auth.currentOrganizationId);
  const currentRole = useAppSelector((state) => state.auth.currentOrganizationRole);
  const isOrgAdmin = currentRole === "OWNER" || currentRole === "ADMIN";
  const {
    members,
    loading,
    totalCount,
    roleCounts,
    error,
    refresh,
    refreshQuietly,
    updateRole,
    remove,
  } = useOrgMembers();
  const navigate = useNavigate();
  // Seats are shown to org OWNER and ADMIN only, the roles the billing read allows.
  const billing = useBillingSummary("admins");
  const refreshSeats = billing.refreshQuietly;
  const [page, setPage] = useState(0);
  const [search, setSearch] = useState("");
  const [appliedSearch, setAppliedSearch] = useState("");
  const [roleFilter, setRoleFilter] = useState<number | undefined>(undefined);
  const [inviteOpen, setInviteOpen] = useState(false);
  const [invitationsRefreshKey, setInvitationsRefreshKey] = useState(0);

  useEffect(() => {
    if (search === appliedSearch) return;
    const timer = setTimeout(() => {
      setAppliedSearch(search);
      setPage(0);
    }, 300);
    return () => clearTimeout(timer);
  }, [search, appliedSearch]);

  const query = useMemo(
    () => ({ page, search: appliedSearch || undefined, roleFilter }),
    [page, appliedSearch, roleFilter],
  );

  useEffect(() => {
    refresh(query);
  }, [refresh, query]);

  // Invitees accept and decline from their own sessions, so both tables reload in place together.
  const reloadInPlace = useCallback(() => {
    refreshQuietly(query);
    setInvitationsRefreshKey((n) => n + 1);
    refreshSeats();
  }, [refreshQuietly, refreshSeats, query]);
  useRefreshOnReturn(reloadInPlace);

  const removeMember = useCallback(
    async (userId: string) => {
      await remove(userId);
      refreshSeats();
      // The next page moves up by one row, and a page can lose its last one.
      if (members.length === 1 && page > 0) setPage(page - 1);
      else refreshQuietly(query);
    },
    [remove, refreshSeats, refreshQuietly, query, members.length, page],
  );

  const openBilling = useCallback(() => navigate(BILLING_PATH), [navigate]);
  const seatUsage = billing.usage;
  const overMemberLimit =
    seatUsage !== null && isOverMemberLimit(seatUsage.activeMembers, seatUsage.maxMembers);

  const handleInvalidateCaches = async (userId: string, displayName: string) => {
    if (!organizationId) return;
    const client = createClient(AuthService, unaryTransport);
    await client.rotateCacheKeySeed({ targetUserId: userId, organizationId });
    toast.success(`Local caches invalidated for ${displayName}.`);
  };

  return (
    <PageContainer>
      <PageHeader title="Members">
        {isOrgAdmin && (
          <Button size="md" onClick={() => setInviteOpen(true)}>
            <UserPlus size={16} weight="bold" />
            Invite member
          </Button>
        )}
      </PageHeader>

      <StatGrid>
        <StatTile
          label="Members"
          value={roleCounts ? roleCounts.owners + roleCounts.admins + roleCounts.members : "-"}
        />
        <StatTile label="Admins" value={roleCounts ? roleCounts.owners + roleCounts.admins : "-"} />
        <StatTile label="Regular members" value={roleCounts?.members ?? "-"} />
      </StatGrid>

      {overMemberLimit && (
        <Notice tone="warning" title="Over the member limit" testId="members-over-limit">
          Nobody loses access. New invitations are paused until{" "}
          {billing.isOwner ? "you add seats." : "the owner adds seats."}
        </Notice>
      )}

      <div className="flex flex-col sm:flex-row sm:flex-wrap sm:items-center gap-2 md:gap-4">
        <SearchField
          value={search}
          onChange={setSearch}
          placeholder="Search by name or email..."
          containerClassName="flex-1 max-w-sm"
        />

        <Select
          value={roleFilter !== undefined ? String(roleFilter) : ""}
          onChange={(val) => {
            setRoleFilter(val ? Number(val) : undefined);
            setPage(0);
          }}
          options={ROLE_FILTER_OPTIONS}
          placeholder="All roles"
        />

        {isOrgAdmin && seatUsage && billing.account && (
          <div className="sm:ml-auto">
            <SeatUsageSummary
              usage={seatUsage}
              paidSeats={billing.account.effectivePlan !== FREE_PLAN_ID}
              isOwner={billing.isOwner}
              onAddSeats={openBilling}
            />
          </div>
        )}
      </div>

      {error && <Notice tone="danger">{error}</Notice>}

      <Table>
        <TableHeader>
          <TableRow hoverable={false}>
            <TableHead>Member</TableHead>
            <TableHead align="center">Role</TableHead>
            <TableHead align="center" className="hidden sm:table-cell">
              Status
            </TableHead>
            <TableHead align="right">Actions</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {loading ? (
            <TableLoading colSpan={4} message="Loading members..." />
          ) : members.length === 0 ? (
            <TableEmpty
              colSpan={4}
              icon={<User size={48} weight="duotone" />}
              title={
                search || roleFilter !== undefined
                  ? "No members match your filters"
                  : "No members found"
              }
            />
          ) : (
            members.map((member) => (
              <MemberRow
                key={member.userId}
                member={member}
                currentUserId={currentUser?.id}
                organizationId={organizationId}
                onUpdateRole={updateRole}
                onRemove={removeMember}
                onInvalidateCaches={handleInvalidateCaches}
              />
            ))
          )}
        </TableBody>
      </Table>

      {totalCount > MEMBER_ROSTER_PAGE_SIZE && (
        <TablePagination
          page={page}
          pageSize={MEMBER_ROSTER_PAGE_SIZE}
          totalCount={totalCount}
          onChange={setPage}
        />
      )}

      {isOrgAdmin && organizationId && (
        <InvitationsTable
          organizationId={organizationId}
          refreshKey={invitationsRefreshKey}
          onChanged={refreshSeats}
        />
      )}

      {inviteOpen && organizationId && (
        <InviteMemberDialog
          organizationId={organizationId}
          onClose={() => setInviteOpen(false)}
          onInvited={reloadInPlace}
          onRefused={refreshSeats}
          onAddSeats={openBilling}
        />
      )}
    </PageContainer>
  );
}
