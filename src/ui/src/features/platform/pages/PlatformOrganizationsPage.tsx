import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import {
  ArrowCounterClockwise,
  Buildings,
  CheckCircle,
  Clock,
  Crown,
  DotsThreeVertical,
  Lifebuoy,
  MagnifyingGlass,
  Plus,
  Prohibit,
  ShieldWarning,
  Trash,
} from "@phosphor-icons/react";
import { useDocumentTitle } from "@/shared/hooks/useDocumentTitle";
import { cn } from "@/shared/utils/cn";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { ActionMenu, ActionMenuItem } from "@/components/ui/action-menu";
import { ReasonDialog } from "@/components/ui/reason-dialog";
import {
  Table,
  TableBody,
  TableCell,
  TableEmpty,
  TableHead,
  TableHeader,
  TableLoading,
  TableRow,
} from "@/components/ui/table";
import { formatRelativeTime } from "@/shared/utils/dateFormatting";
import { friendlyErrorMessage } from "@/config";
import { getAvatarGradientStyle, getInitials } from "@/components/subject/utils";
import { platformOrgsApi } from "@/features/platform/api/systemDirectoryApi";
import { CreateOrganizationDialog } from "@/features/platform/components/CreateOrganizationDialog";
import { PlatformOrgDetailDialog } from "@/features/platform/components/PlatformOrgDetailDialog";
import { RequestSupportSessionDialog } from "@/features/platform/components/RequestSupportSessionDialog";
import { TransferOwnershipDialog } from "@/features/platform/components/TransferOwnershipDialog";
import type { TransferTarget } from "@/features/platform/utils/ownershipTransfer";
import type { PlatformOrganizationSummary } from "@uniffy/proto/superadmin/v1/system_directory_pb";

type PendingOrgRowAction = {
  kind: "suspend" | "unsuspend" | "restore" | "delete";
  org: PlatformOrganizationSummary;
};

type ProtoTimestamp = { seconds: number | bigint; nanos: number };

const PAGE_SIZE = 50;

function protoToDate(ts: ProtoTimestamp | undefined): Date | undefined {
  if (!ts) return undefined;
  const ms = typeof ts.seconds === "bigint" ? Number(ts.seconds) * 1000 : ts.seconds * 1000;
  return new Date(ms);
}

function MailSourceBadge({ source }: { source: string }) {
  const map: Record<string, { label: string; cls: string }> = {
    per_org: {
      label: "Per-org",
      cls: "bg-blue-100 text-blue-800 dark:bg-blue-900/30 dark:text-blue-400",
    },
    deployment: {
      label: "Deployment",
      cls: "bg-violet-100 text-violet-800 dark:bg-violet-900/30 dark:text-violet-400",
    },
    env: {
      label: "Env",
      cls: "bg-emerald-100 text-emerald-800 dark:bg-emerald-900/30 dark:text-emerald-400",
    },
    none: {
      label: "Not configured",
      cls: "bg-muted text-muted-foreground",
    },
  };
  const entry = map[source] ?? map.none;
  return (
    <span
      className={cn(
        "inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium",
        entry.cls,
      )}
    >
      {entry.label}
    </span>
  );
}

function StatusBadge({ org }: { org: PlatformOrganizationSummary }) {
  if (org.deletedAt) {
    const purge = protoToDate(org.purgeAt);
    const purgeLabel = purge ? formatRelativeTime(purge.toISOString()) : "soon";
    return (
      <span className="inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-xs font-semibold bg-gradient-to-r from-red-100 to-red-200 text-red-700 dark:from-red-950 dark:to-red-900 dark:text-red-300">
        <Trash size={12} weight="fill" />
        Purge {purgeLabel}
      </span>
    );
  }
  if (org.isSuspended) {
    return (
      <span className="inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-xs font-semibold bg-gradient-to-r from-amber-100 to-amber-200 text-amber-700 dark:from-amber-950 dark:to-amber-900 dark:text-amber-300">
        <ShieldWarning size={12} weight="fill" />
        Suspended
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-xs font-semibold bg-gradient-to-r from-emerald-100 to-emerald-200 text-emerald-700 dark:from-emerald-950 dark:to-emerald-900 dark:text-emerald-300">
      <CheckCircle size={12} weight="fill" />
      Active
    </span>
  );
}

interface RowActionsProps {
  org: PlatformOrganizationSummary;
  onSuspend: () => void;
  onUnsuspend: () => void;
  onRestore: () => void;
  onDelete: () => void;
  onSupport: () => void;
  onTransfer: () => void;
}

function RowActions({
  org,
  onSuspend,
  onUnsuspend,
  onRestore,
  onDelete,
  onSupport,
  onTransfer,
}: RowActionsProps) {
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  return (
    <>
      <Button
        ref={triggerRef}
        variant="ghost"
        size="xs"
        onClick={(e) => {
          e.stopPropagation();
          setOpen((v) => !v);
        }}
        aria-label="Row actions"
        aria-haspopup="menu"
        aria-expanded={open}
      >
        <DotsThreeVertical size={16} weight="bold" />
      </Button>
      <ActionMenu
        label="Row actions"
        open={open}
        onClose={() => setOpen(false)}
        triggerRef={triggerRef}
      >
        <ActionMenuItem
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            setOpen(false);
            onSupport();
          }}
        >
          <Lifebuoy size={14} weight="duotone" /> Enter support session
        </ActionMenuItem>
        {org.deletedAt ? (
          <ActionMenuItem
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              setOpen(false);
              onRestore();
            }}
          >
            <ArrowCounterClockwise size={14} weight="duotone" /> Restore
          </ActionMenuItem>
        ) : org.isSuspended ? (
          <ActionMenuItem
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              setOpen(false);
              onUnsuspend();
            }}
          >
            <ArrowCounterClockwise size={14} weight="duotone" /> Unsuspend
          </ActionMenuItem>
        ) : (
          <ActionMenuItem
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              setOpen(false);
              onSuspend();
            }}
          >
            <Prohibit size={14} weight="duotone" /> Suspend
          </ActionMenuItem>
        )}
        {!org.deletedAt && (
          <ActionMenuItem
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              setOpen(false);
              onTransfer();
            }}
          >
            <Crown size={14} weight="duotone" /> Transfer ownership
          </ActionMenuItem>
        )}
        {!org.deletedAt && (
          <ActionMenuItem
            type="button"
            destructive
            onClick={(e) => {
              e.stopPropagation();
              setOpen(false);
              onDelete();
            }}
          >
            <Trash size={14} weight="duotone" /> Delete
          </ActionMenuItem>
        )}
      </ActionMenu>
    </>
  );
}

interface OrgStats {
  active: number;
  suspended: number;
  deleted: number;
}

export function PlatformOrganizationsPage() {
  useDocumentTitle("Platform Organizations");
  const [rows, setRows] = useState<PlatformOrganizationSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState("");
  const [includeDeleted, setIncludeDeleted] = useState(false);
  const [onlySuspended, setOnlySuspended] = useState(false);
  const [page, setPage] = useState(0);
  const [totalCount, setTotalCount] = useState(0);
  const [stats, setStats] = useState<OrgStats | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [supportTarget, setSupportTarget] = useState<{ id: string; name: string } | null>(null);
  const [transferTarget, setTransferTarget] = useState<TransferTarget | null>(null);
  const [pending, setPending] = useState<PendingOrgRowAction | null>(null);
  const [pendingBusy, setPendingBusy] = useState(false);
  const [createOpen, setCreateOpen] = useState(false);

  const fetchRows = useCallback(async () => {
    setLoading(true);
    try {
      const response = await platformOrgsApi.list({
        page,
        pageSize: PAGE_SIZE,
        search,
        includeDeleted,
        onlySuspended,
      });
      setRows(response.organizations);
      setTotalCount(response.totalCount);
    } catch (error) {
      const message = friendlyErrorMessage((error as Error).message);
      if (message) toast.error(message);
    } finally {
      setLoading(false);
    }
  }, [page, search, includeDeleted, onlySuspended]);

  const fetchStats = useCallback(async () => {
    try {
      const [active, suspended, withDeleted] = await Promise.all([
        platformOrgsApi.list({ page: 0, pageSize: 1 }),
        platformOrgsApi.list({ page: 0, pageSize: 1, onlySuspended: true }),
        platformOrgsApi.list({ page: 0, pageSize: 1, includeDeleted: true }),
      ]);
      setStats({
        active: active.totalCount,
        suspended: suspended.totalCount,
        deleted: Math.max(0, withDeleted.totalCount - active.totalCount),
      });
    } catch {
      setStats(null);
    }
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react/react-compiler -- fetch on mount and on every filter change; fetchRows raises the loading flag before awaiting the API
    fetchRows();
  }, [fetchRows]);

  useEffect(() => {
    // eslint-disable-next-line react/react-compiler -- fetch on mount; fetchStats only writes state after the await resolves
    fetchStats();
  }, [fetchStats]);

  const refreshAll = useCallback(() => {
    fetchRows();
    fetchStats();
  }, [fetchRows, fetchStats]);

  const runPending = async (reason: string) => {
    if (!pending) return;
    const { kind, org } = pending;
    setPendingBusy(true);
    try {
      if (kind === "suspend") {
        await platformOrgsApi.suspend({ organizationId: org.id, reason });
        toast.success(`Suspended ${org.name}`);
      } else if (kind === "unsuspend") {
        await platformOrgsApi.unsuspend({ organizationId: org.id, reason });
        toast.success(`Unsuspended ${org.name}`);
      } else if (kind === "restore") {
        await platformOrgsApi.restore({ organizationId: org.id, reason });
        toast.success(`Restored ${org.name}`);
      } else {
        await platformOrgsApi.delete({
          organizationId: org.id,
          confirmSlug: org.slug,
          reason,
        });
        toast.success(`Deleted ${org.name}. Owners notified.`);
      }
      setPending(null);
      refreshAll();
    } catch (error) {
      const message = friendlyErrorMessage((error as Error).message);
      if (message) toast.error(message);
    } finally {
      setPendingBusy(false);
    }
  };

  const pageInfo = useMemo(() => {
    const start = page * PAGE_SIZE;
    const end = Math.min(start + rows.length, totalCount);
    return totalCount > 0 ? `${start + 1}-${end} of ${totalCount}` : "0";
  }, [page, rows.length, totalCount]);

  const totalPages = Math.max(1, Math.ceil(totalCount / PAGE_SIZE));

  return (
    <div className="space-y-6">
      <div>
        <div className="flex items-center gap-3 mb-2">
          <Buildings size={24} weight="duotone" className="text-primary shrink-0" />
          <h1 className="text-xl md:text-2xl font-bold">Organizations</h1>
        </div>
        <p className="text-muted-foreground text-sm">
          Cross-tenant directory. Metadata only - tenant content is unreachable from here.
        </p>
      </div>

      <div className="grid grid-cols-3 gap-2 md:gap-4">
        <div className="p-3 md:p-4 rounded-xl bg-surface shadow-edge">
          <p className="text-xl md:text-2xl font-bold">{stats?.active ?? "-"}</p>
          <p className="text-xs md:text-sm text-muted-foreground">Organizations</p>
        </div>
        <div className="p-3 md:p-4 rounded-xl bg-surface shadow-edge">
          <p className="text-xl md:text-2xl font-bold">{stats?.suspended ?? "-"}</p>
          <p className="text-xs md:text-sm text-muted-foreground">Suspended</p>
        </div>
        <div className="p-3 md:p-4 rounded-xl bg-surface shadow-edge">
          <p className="text-xl md:text-2xl font-bold">{stats?.deleted ?? "-"}</p>
          <p className="text-xs md:text-sm text-muted-foreground">Pending purge</p>
        </div>
      </div>

      <div className="flex flex-col sm:flex-row sm:items-center gap-2 md:gap-4">
        <div className="relative flex-1 max-w-sm">
          <MagnifyingGlass
            size={16}
            className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground"
          />
          <Input
            type="text"
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              setPage(0);
            }}
            placeholder="Search by name or slug..."
            className="pl-9 pr-4"
          />
        </div>
        <Checkbox
          label="Suspended only"
          checked={onlySuspended}
          onChange={(e) => {
            setOnlySuspended(e.target.checked);
            setPage(0);
          }}
        />
        <Checkbox
          label="Include deleted"
          checked={includeDeleted}
          onChange={(e) => {
            setIncludeDeleted(e.target.checked);
            setPage(0);
          }}
        />
        <Button variant="default" onClick={() => setCreateOpen(true)} className="sm:ml-auto">
          <Plus size={16} weight="bold" />
          New organization
        </Button>
      </div>

      <Table>
        <TableHeader>
          <TableRow hoverable={false}>
            <TableHead>Organization</TableHead>
            <TableHead className="hidden lg:table-cell">Slug</TableHead>
            <TableHead align="center">Members</TableHead>
            <TableHead className="hidden md:table-cell">Mail</TableHead>
            <TableHead className="hidden md:table-cell" align="center">
              DEK
            </TableHead>
            <TableHead className="hidden lg:table-cell">Last activity</TableHead>
            <TableHead align="center">Status</TableHead>
            <TableHead align="right">Actions</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {loading ? (
            <TableLoading colSpan={8} message="Loading organizations..." />
          ) : rows.length === 0 ? (
            <TableEmpty
              colSpan={8}
              icon={<Buildings size={48} weight="duotone" />}
              title="No organizations match"
              description={
                search ? "Try a different search term" : "No organizations have been created yet."
              }
            />
          ) : (
            rows.map((org) => (
              <TableRow
                key={org.id}
                onClick={() => setSelectedId(org.id)}
                className="cursor-pointer"
              >
                <TableCell>
                  <div className="flex items-center gap-3">
                    <div
                      className="w-10 h-10 rounded-lg flex items-center justify-center text-sm font-semibold text-white shrink-0"
                      style={getAvatarGradientStyle(org.name)}
                    >
                      {getInitials(org.name)}
                    </div>
                    <div className="min-w-0">
                      <p className="font-semibold text-foreground truncate">{org.name}</p>
                      <p className="text-xs text-muted-foreground capitalize">{org.plan}</p>
                    </div>
                  </div>
                </TableCell>
                <TableCell className="hidden lg:table-cell">
                  <code className="px-2 py-1 rounded bg-muted text-xs font-mono">{org.slug}</code>
                </TableCell>
                <TableCell align="center">
                  <span className="inline-flex items-center justify-center min-w-7 h-7 rounded-full bg-primary/10 text-primary text-xs font-semibold px-2">
                    {org.memberCount}
                  </span>
                </TableCell>
                <TableCell className="hidden md:table-cell">
                  <MailSourceBadge source={org.mailConfigSource} />
                </TableCell>
                <TableCell className="hidden md:table-cell" align="center">
                  {org.encryptionVersion > 0 ? (
                    <span className="text-xs font-mono">v{org.encryptionVersion}</span>
                  ) : (
                    <span className="text-xs text-muted-foreground">-</span>
                  )}
                </TableCell>
                <TableCell className="hidden lg:table-cell text-muted-foreground">
                  {org.lastActivityAt ? (
                    <span className="inline-flex items-center gap-1 text-xs">
                      <Clock size={12} weight="duotone" />
                      {formatRelativeTime(protoToDate(org.lastActivityAt)?.toISOString() ?? "")}
                    </span>
                  ) : (
                    <span className="text-xs">-</span>
                  )}
                </TableCell>
                <TableCell align="center">
                  <StatusBadge org={org} />
                </TableCell>
                <TableCell align="right">
                  <RowActions
                    org={org}
                    onSuspend={() => setPending({ kind: "suspend", org })}
                    onUnsuspend={() => setPending({ kind: "unsuspend", org })}
                    onRestore={() => setPending({ kind: "restore", org })}
                    onDelete={() => setPending({ kind: "delete", org })}
                    onSupport={() => setSupportTarget({ id: org.id, name: org.name })}
                    onTransfer={() => setTransferTarget({ id: org.id, name: org.name })}
                  />
                </TableCell>
              </TableRow>
            ))
          )}
        </TableBody>
      </Table>

      <div className="flex items-center justify-between text-xs text-muted-foreground">
        <span>{pageInfo}</span>
        <div className="flex items-center gap-2">
          <Button
            variant="ghost"
            size="xs"
            disabled={page <= 0}
            onClick={() => setPage((p) => Math.max(0, p - 1))}
          >
            Prev
          </Button>
          <span>
            Page {page + 1} / {totalPages}
          </span>
          <Button
            variant="ghost"
            size="xs"
            disabled={page + 1 >= totalPages}
            onClick={() => setPage((p) => p + 1)}
          >
            Next
          </Button>
        </div>
      </div>

      {selectedId && (
        <PlatformOrgDetailDialog
          organizationId={selectedId}
          onClose={() => setSelectedId(null)}
          onChanged={refreshAll}
        />
      )}

      {createOpen && (
        <CreateOrganizationDialog onClose={() => setCreateOpen(false)} onCreated={refreshAll} />
      )}

      {supportTarget && (
        <RequestSupportSessionDialog
          organizationId={supportTarget.id}
          organizationName={supportTarget.name}
          onClose={() => setSupportTarget(null)}
          onCreated={refreshAll}
        />
      )}

      {transferTarget && (
        <TransferOwnershipDialog
          organization={transferTarget}
          onClose={() => setTransferTarget(null)}
          onDone={refreshAll}
        />
      )}

      <ReasonDialog
        isOpen={!!pending}
        onClose={() => {
          if (!pendingBusy) setPending(null);
        }}
        onConfirm={runPending}
        title={
          !pending
            ? ""
            : pending.kind === "suspend"
              ? `Suspend ${pending.org.name}?`
              : pending.kind === "unsuspend"
                ? `Unsuspend ${pending.org.name}?`
                : pending.kind === "restore"
                  ? `Restore ${pending.org.name}?`
                  : `Delete ${pending.org.name}?`
        }
        description={
          pending?.kind === "suspend"
            ? "Members lose access to this organization until it is lifted. Their sessions in other organizations stay signed in."
            : pending?.kind === "unsuspend"
              ? "Members regain access to this organization. Nobody has to sign in again."
              : pending?.kind === "restore"
                ? "Clears the scheduled purge. The workspace becomes accessible again."
                : pending?.kind === "delete"
                  ? "Soft-deletes the workspace. Restorable for 30 days; owners are notified."
                  : undefined
        }
        confirmSlug={
          pending?.kind === "delete"
            ? {
                slug: pending.org.slug,
                helperText: "Workspace stays restorable for 30 days after this point.",
              }
            : undefined
        }
        confirmLabel={
          pending?.kind === "suspend"
            ? "Suspend"
            : pending?.kind === "unsuspend"
              ? "Unsuspend"
              : pending?.kind === "restore"
                ? "Restore"
                : "Delete"
        }
        variant={
          pending?.kind === "unsuspend" || pending?.kind === "restore" ? "warning" : "danger"
        }
        loading={pendingBusy}
      />
    </div>
  );
}
