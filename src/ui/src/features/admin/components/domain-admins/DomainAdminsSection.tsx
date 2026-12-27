import { useEffect, useState } from "react";
import {
  Crown,
  Plus,
  Trash,
  ChatCircle,
  FolderSimple,
  Note,
  CalendarBlank,
  Kanban,
  Robot,
} from "@phosphor-icons/react";
import { toast } from "sonner";
import { useDomainAdmins, getDomainTypeLabel } from "@/features/admin/hooks/useAdminHooks";
import { DomainType } from "@uniffy/proto/common/v1/common_pb";
import type { SerializedDomainAdminInfo } from "@/features/admin/store/adminSlice";
import { SubjectAvatar, SUBJECT_TYPE } from "@/components/subject";
import { TabStrip } from "@/components/ui/tabs";
import { PageHeader, PageContainer } from "@/components/ui/page";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Button } from "@/components/ui/button";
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
import { formatProtoDate } from "@/shared/utils/dateFormatting";
import { GrantDomainAdminDialog } from "@/features/admin/components/domain-admins/GrantDomainAdminDialog";

const DOMAIN_TABS = [
  { value: undefined, label: "All" },
  { value: DomainType.CHAT, label: "Chat" },
  { value: DomainType.FILES, label: "Files" },
  { value: DomainType.NOTES, label: "Notes" },
  { value: DomainType.CALENDAR, label: "Calendar" },
  { value: DomainType.PROJECTS, label: "Projects" },
  { value: DomainType.AGENTS, label: "Agents" },
] as const;

const tabKey = (domain: number | undefined) => String(domain ?? "all");

const DOMAIN_BADGE_STYLES: Record<number, string> = {
  [DomainType.CHAT]: "bg-violet-100 text-violet-800 dark:bg-violet-900/30 dark:text-violet-400",
  [DomainType.FILES]: "bg-blue-100 text-blue-800 dark:bg-blue-900/30 dark:text-blue-400",
  [DomainType.NOTES]: "bg-primary/10 text-primary",
  [DomainType.CALENDAR]: "bg-rose-100 text-rose-800 dark:bg-rose-900/30 dark:text-rose-400",
  [DomainType.PROJECTS]:
    "bg-emerald-100 text-emerald-800 dark:bg-emerald-900/30 dark:text-emerald-400",
  [DomainType.AGENTS]: "bg-amber-100 text-amber-800 dark:bg-amber-900/30 dark:text-amber-400",
};

const DOMAIN_ICONS: Record<number, React.ElementType> = {
  [DomainType.CHAT]: ChatCircle,
  [DomainType.FILES]: FolderSimple,
  [DomainType.NOTES]: Note,
  [DomainType.CALENDAR]: CalendarBlank,
  [DomainType.PROJECTS]: Kanban,
  [DomainType.AGENTS]: Robot,
};

function DomainBadge({ domain }: { domain: number }) {
  const Icon = DOMAIN_ICONS[domain];
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs font-medium ${DOMAIN_BADGE_STYLES[domain] || "bg-muted text-muted-foreground"}`}
    >
      {Icon && <Icon className="h-3.5 w-3.5" weight="duotone" />}
      {getDomainTypeLabel(domain)} Admin
    </span>
  );
}

interface DomainAdminRowProps {
  admin: SerializedDomainAdminInfo;
  onRevoke: (userId: string, domain: number, displayName: string) => void;
}

function DomainAdminRow({ admin, onRevoke }: DomainAdminRowProps) {
  return (
    <TableRow>
      <TableCell>
        <div className="flex items-center gap-3">
          <SubjectAvatar
            subject={{
              id: admin.userId,
              name: admin.displayName,
              email: admin.email,
              type: SUBJECT_TYPE.USER,
              ...(admin.avatarUrl ? { avatarUrl: admin.avatarUrl } : {}),
            }}
            size="sm"
          />
          <div>
            <p className="text-sm font-medium text-foreground">{admin.displayName}</p>
            <p className="text-xs text-muted-foreground">{admin.email}</p>
          </div>
        </div>
      </TableCell>
      <TableCell>
        <DomainBadge domain={admin.domain} />
      </TableCell>
      <TableCell className="hidden md:table-cell">
        <span className="text-sm text-muted-foreground">
          {admin.grantedAt ? formatProtoDate(admin.grantedAt) : "-"}
        </span>
      </TableCell>
      <TableCell>
        <button
          onClick={() => onRevoke(admin.userId, admin.domain, admin.displayName)}
          className="rounded p-1 text-muted-foreground transition-opacity hover:bg-red-500/10 hover:text-red-500 md:opacity-0 md:focus-visible:opacity-100 md:group-hover:opacity-100"
          title="Revoke domain admin"
        >
          <Trash className="h-4 w-4" />
        </button>
      </TableCell>
    </TableRow>
  );
}

export function DomainAdminsSection() {
  const { domainAdmins, loading, refresh, grant, revoke } = useDomainAdmins();
  const [activeTab, setActiveTab] = useState<number | undefined>(undefined);
  const [showGrantDialog, setShowGrantDialog] = useState(false);
  const [revokeTarget, setRevokeTarget] = useState<{
    userId: string;
    domain: number;
    displayName: string;
  } | null>(null);

  useEffect(() => {
    refresh({ domainFilter: activeTab });
  }, [activeTab, refresh]);

  const handleGrant = async (userId: string, domain: number) => {
    await grant(userId, domain);
    toast.success("Domain admin granted");
  };

  const handleRevoke = async () => {
    if (!revokeTarget) return;
    await revoke(revokeTarget.userId, revokeTarget.domain);
    toast.success("Domain admin revoked");
    setRevokeTarget(null);
  };

  const filteredAdmins =
    activeTab !== undefined ? domainAdmins.filter((da) => da.domain === activeTab) : domainAdmins;

  return (
    <PageContainer>
      <PageHeader title="Domain admins">
        <Button size="md" onClick={() => setShowGrantDialog(true)}>
          <Plus size={16} weight="bold" />
          Assign admin
        </Button>
      </PageHeader>

      <TabStrip
        ariaLabel="Domain"
        items={DOMAIN_TABS.map((tab) => ({ value: tabKey(tab.value), label: tab.label }))}
        value={tabKey(activeTab)}
        onChange={(key) =>
          setActiveTab(DOMAIN_TABS.find((tab) => tabKey(tab.value) === key)?.value)
        }
      />

      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Member</TableHead>
            <TableHead>Domain</TableHead>
            <TableHead className="hidden md:table-cell">Granted</TableHead>
            <TableHead className="w-12" />
          </TableRow>
        </TableHeader>
        <TableBody>
          {loading ? (
            <TableLoading colSpan={4} message="Loading domain admins..." />
          ) : filteredAdmins.length === 0 ? (
            <TableEmpty
              colSpan={4}
              icon={<Crown className="h-10 w-10" weight="duotone" />}
              title="No domain admins"
              description="Assign domain admin roles to give users elevated access within specific domains."
              action={
                <Button size="sm" onClick={() => setShowGrantDialog(true)}>
                  <Plus size={16} weight="bold" />
                  Assign admin
                </Button>
              }
            />
          ) : (
            filteredAdmins.map((da) => (
              <DomainAdminRow
                key={da.id}
                admin={da}
                onRevoke={(userId, domain, displayName) =>
                  setRevokeTarget({ userId, domain, displayName })
                }
              />
            ))
          )}
        </TableBody>
      </Table>

      <GrantDomainAdminDialog
        open={showGrantDialog}
        onClose={() => setShowGrantDialog(false)}
        onGrant={handleGrant}
        preselectedDomain={activeTab}
      />

      <ConfirmDialog
        isOpen={!!revokeTarget}
        onClose={() => setRevokeTarget(null)}
        onConfirm={handleRevoke}
        title="Revoke domain admin?"
        message={`This will remove ${revokeTarget?.displayName}'s ${getDomainTypeLabel(revokeTarget?.domain ?? 0)} Admin role. They will lose elevated permissions in that domain.`}
        confirmLabel="Revoke"
        variant="danger"
      />
    </PageContainer>
  );
}
