import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import {
  Buildings,
  Calendar,
  CheckCircle,
  Clock,
  EnvelopeSimple,
  HandPalm,
  Info,
  PlayCircle,
  ShieldCheck,
  SignOut,
  Trash,
  UserCircle,
  XCircle,
} from "@phosphor-icons/react";
import { Modal, ModalBody, ModalFooter, ModalHeader } from "@/components/ui/modal";
import { Button } from "@/components/ui/button";
import { ReasonDialog } from "@/components/ui/reason-dialog";
import { cn } from "@/shared/utils/cn";
import { formatProtoDateTime, formatRelativeTime } from "@/shared/utils/dateFormatting";
import { friendlyErrorMessage } from "@/config";
import { getAvatarGradientStyle, getInitials } from "@/components/subject/utils";
import { platformUsersApi } from "@/features/platform/api/systemDirectoryApi";
import { BillingNotice } from "@/features/billing/components/BillingNotice";
import {
  ChangeUserDeletionDialog,
  ScheduleUserDeletionDialog,
} from "@/features/platform/components/UserDeletionDialogs";
import type { DeletionChange } from "@/features/platform/utils/deletionChanges";
import { deletionBadge, deletionReport } from "@/features/platform/utils/deletionState";
import { platformUserActions, userLifecycle } from "@/features/platform/utils/userActions";
import type {
  PlatformUserDetail,
  PlatformUserMembership,
} from "@uniffy/proto/superadmin/v1/system_directory_pb";

type PendingUserAction = "force-logout" | "toggle-admin";

type ProtoTimestamp = { seconds: number | bigint; nanos: number };

function protoToDate(ts: ProtoTimestamp | undefined): Date | undefined {
  if (!ts) return undefined;
  const ms = typeof ts.seconds === "bigint" ? Number(ts.seconds) * 1000 : ts.seconds * 1000;
  return new Date(ms);
}

type Tab = "info" | "memberships";

interface Props {
  userId: string;
  onClose: () => void;
  onChanged: () => void;
  selfId?: string;
}

function Field({
  label,
  icon: Icon,
  children,
  className,
}: {
  label: string;
  icon?: typeof Info;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <div className={className}>
      <p className="text-xs font-medium text-muted-foreground mb-1">{label}</p>
      <div className="flex items-center gap-2 p-2 rounded-md bg-muted/50 min-h-9">
        {Icon && <Icon size={16} weight="duotone" className="text-muted-foreground shrink-0" />}
        <span className="text-sm min-w-0 break-all">{children}</span>
      </div>
    </div>
  );
}

export function PlatformUserDetailDialog({ userId, onClose, onChanged, selfId }: Props) {
  const [detail, setDetail] = useState<PlatformUserDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [tab, setTab] = useState<Tab>("info");
  const [pending, setPending] = useState<PendingUserAction | null>(null);
  const [deletionRequest, setDeletionRequest] = useState<"schedule" | DeletionChange | null>(null);

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      const response = await platformUsersApi.get({ userId });
      setDetail(response.user ?? null);
    } catch (error) {
      const message = friendlyErrorMessage((error as Error).message);
      if (message) toast.error(message);
    } finally {
      setLoading(false);
    }
  }, [userId]);

  useEffect(() => {
    // eslint-disable-next-line react/react-compiler -- fetch on mount and whenever the dialog switches user; refresh raises the loading flag before awaiting the API
    refresh();
  }, [refresh]);

  const runPending = async (reason: string) => {
    if (!detail?.summary || !pending) return;
    const kind = pending;
    const isAdmin = detail.summary.isSystemAdmin;
    setSubmitting(true);
    try {
      if (kind === "force-logout") {
        await platformUsersApi.forceLogout({ userId, reason });
        toast.success("Logout forced");
      } else {
        await platformUsersApi.setSystemAdmin({
          userId,
          isSystemAdmin: !isAdmin,
          reason,
        });
        toast.success(isAdmin ? "System admin revoked" : "System admin granted");
      }
      setPending(null);
      await refresh();
      onChanged();
    } catch (error) {
      const message = friendlyErrorMessage((error as Error).message);
      if (message) toast.error(message);
    } finally {
      setSubmitting(false);
    }
  };

  const tabs: Array<{ id: Tab; label: string; icon: typeof Info }> = [
    { id: "info", label: "Info", icon: Info },
    { id: "memberships", label: "Memberships", icon: Buildings },
  ];

  const summary = detail?.summary;
  const isSelf = selfId === userId;
  const displayName = summary ? summary.fullName || summary.username || summary.email : "User";
  const lastLogin = summary ? protoToDate(summary.lastLoginAt) : undefined;
  const lifecycle = summary ? userLifecycle(summary) : null;
  const actions = summary ? platformUserActions(summary, isSelf) : null;
  const deletion = summary && lifecycle === "deletion-scheduled" ? deletionReport(summary) : null;

  const afterDeletionChange = () => {
    void refresh();
    onChanged();
  };

  const renderInfoTab = () => {
    if (!summary) return null;
    return (
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        {deletion && (
          <div className="sm:col-span-2">
            <BillingNotice
              tone={deletion.tone}
              title={deletion.title}
              testId="platform-user-deletion"
            >
              {deletion.lines.map((line) => (
                <p key={line} className="break-words">
                  {line}
                </p>
              ))}
            </BillingNotice>
          </div>
        )}
        <Field label="Email" icon={EnvelopeSimple}>
          <span className="inline-flex items-center gap-1.5">
            {summary.email}
            {summary.emailVerified ? (
              <CheckCircle
                size={14}
                weight="fill"
                className="text-emerald-600 dark:text-emerald-400 shrink-0"
              />
            ) : (
              <XCircle size={14} className="text-muted-foreground shrink-0" />
            )}
          </span>
        </Field>
        <Field label="Username" icon={UserCircle}>
          <span className="font-mono">@{summary.username}</span>
        </Field>
        {summary.fullName && <Field label="Full name">{summary.fullName}</Field>}
        <Field label="Role" icon={ShieldCheck}>
          {summary.isSystemAdmin ? "System administrator" : "Member"}
        </Field>
        <Field label="Status" icon={summary.isActive ? CheckCircle : XCircle}>
          {lifecycle === "erased"
            ? `Erased ${formatProtoDateTime(summary.erasedAt)}`
            : lifecycle === "deletion-scheduled"
              ? deletionBadge(summary).label
              : summary.isActive
                ? "Active"
                : "Inactive"}
        </Field>
        <Field label="Memberships" icon={Buildings}>
          {summary.orgMembershipsCount} organization
          {summary.orgMembershipsCount !== 1 ? "s" : ""}
        </Field>
        {lastLogin && (
          <Field label="Last login" icon={Clock}>
            {formatRelativeTime(lastLogin.toISOString())}
          </Field>
        )}
        <Field label="Created" icon={Calendar}>
          {formatProtoDateTime(summary.createdAt)}
        </Field>
      </div>
    );
  };

  const renderMembershipsTab = () => {
    if (!detail) return null;
    if (detail.memberships.length === 0) {
      return (
        <div className="text-center py-8">
          <Buildings size={32} weight="duotone" className="mx-auto text-subtle-foreground mb-3" />
          <p className="text-sm text-muted-foreground">Not a member of any organization</p>
        </div>
      );
    }
    return (
      <div className="space-y-2">
        {detail.memberships.map((m: PlatformUserMembership) => (
          <div
            key={m.organizationId}
            className="flex items-center gap-3 p-2 rounded-md bg-muted/50"
          >
            <div
              className="w-10 h-10 rounded-lg flex items-center justify-center text-sm font-semibold text-white shrink-0"
              style={getAvatarGradientStyle(m.organizationName)}
            >
              {getInitials(m.organizationName)}
            </div>
            <div className="min-w-0 flex-1">
              <p className="text-sm font-medium truncate">{m.organizationName}</p>
              <code className="text-xs text-muted-foreground font-mono truncate block">
                {m.organizationSlug}
              </code>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              {m.isSuspended && (
                <span className="inline-flex items-center rounded-full px-2 py-0.5 text-[10px] font-semibold bg-gradient-to-r from-amber-100 to-amber-200 text-amber-700 dark:from-amber-950 dark:to-amber-900 dark:text-amber-300">
                  Suspended
                </span>
              )}
              {m.deletedAt && (
                <span className="inline-flex items-center rounded-full px-2 py-0.5 text-[10px] font-semibold bg-gradient-to-r from-red-100 to-red-200 text-red-700 dark:from-red-950 dark:to-red-900 dark:text-red-300">
                  Deleted
                </span>
              )}
              <span className="text-[10px] uppercase tracking-wider font-semibold text-muted-foreground">
                {m.role}
              </span>
            </div>
          </div>
        ))}
      </div>
    );
  };

  return (
    <Modal
      onClose={onClose}
      closeDisabled={submitting}
      maxWidth="max-w-2xl"
      className="flex flex-col max-h-[85dvh]"
    >
      <ModalHeader
        title={displayName}
        description={summary?.email}
        onClose={onClose}
        closeDisabled={submitting}
      />

      <div className="flex border-b border-border">
        {tabs.map(({ id, label, icon: Icon }) => (
          <button
            key={id}
            type="button"
            onClick={() => setTab(id)}
            className={cn(
              "flex items-center justify-center gap-1.5 px-4 py-2.5 text-sm font-medium transition-colors relative",
              tab === id ? "text-foreground" : "text-muted-foreground hover:text-foreground",
            )}
          >
            <Icon size={16} weight="duotone" />
            {label}
            {tab === id && <div className="absolute bottom-0 left-0 right-0 h-0.5 bg-primary" />}
          </button>
        ))}
      </div>

      <ModalBody scrollable={false} className="flex-1 min-h-0 overflow-y-auto">
        {loading || !detail ? (
          <div className="py-12 text-center text-sm text-muted-foreground">Loading...</div>
        ) : tab === "memberships" ? (
          renderMembershipsTab()
        ) : (
          renderInfoTab()
        )}
      </ModalBody>

      {summary && actions && lifecycle !== "erased" && (
        <ModalFooter className="flex-wrap">
          <Button
            type="button"
            variant="outline"
            className="mr-auto"
            disabled={submitting || !actions.forceLogout}
            onClick={() => setPending("force-logout")}
            title={isSelf ? "Cannot force-logout yourself" : undefined}
          >
            <SignOut size={14} weight="duotone" /> Force logout
          </Button>
          {actions.scheduleDeletion && (
            <Button
              type="button"
              variant="outline"
              className="text-destructive"
              disabled={submitting}
              onClick={() => setDeletionRequest("schedule")}
            >
              <Trash size={14} weight="duotone" /> Schedule deletion
            </Button>
          )}
          {actions.holdDeletion && (
            <Button
              type="button"
              variant="outline"
              disabled={submitting}
              onClick={() => setDeletionRequest("hold")}
            >
              <HandPalm size={14} weight="duotone" /> Put on hold
            </Button>
          )}
          {actions.releaseDeletion && (
            <Button
              type="button"
              variant="outline"
              className="text-destructive"
              disabled={submitting}
              onClick={() => setDeletionRequest("release")}
            >
              <PlayCircle size={14} weight="duotone" /> Release hold
            </Button>
          )}
          {actions.cancelDeletion && (
            <Button
              type="button"
              variant="outline"
              disabled={submitting}
              onClick={() => setDeletionRequest("cancel")}
            >
              <CheckCircle size={14} weight="duotone" /> Cancel deletion
            </Button>
          )}
          <Button
            type="button"
            variant={summary.isSystemAdmin ? "outline" : "default"}
            disabled={submitting || !actions.toggleSystemAdmin}
            onClick={() => setPending("toggle-admin")}
            title={
              isSelf && summary.isSystemAdmin
                ? "Cannot revoke your own system admin role"
                : undefined
            }
          >
            <ShieldCheck size={14} weight="duotone" />
            {summary.isSystemAdmin ? "Revoke system admin" : "Grant system admin"}
          </Button>
        </ModalFooter>
      )}

      <ReasonDialog
        isOpen={!!pending && !!summary}
        onClose={() => {
          if (!submitting) setPending(null);
        }}
        onConfirm={runPending}
        title={
          !summary
            ? ""
            : pending === "force-logout"
              ? `Force-logout ${summary.email}?`
              : summary.isSystemAdmin
                ? `Revoke system admin from ${summary.email}?`
                : `Grant system admin to ${summary.email}?`
        }
        description={
          pending === "force-logout"
            ? "Bumps the token version and invalidates every active JWT for this user."
            : summary?.isSystemAdmin
              ? "User loses access to /platform/* and is logged out everywhere."
              : "User gains access to /platform/* and is logged out everywhere."
        }
        confirmLabel={
          pending === "force-logout" ? "Force logout" : summary?.isSystemAdmin ? "Revoke" : "Grant"
        }
        variant={
          pending === "toggle-admin" && summary && !summary.isSystemAdmin ? "warning" : "danger"
        }
        loading={submitting}
      />

      {summary && deletionRequest === "schedule" && (
        <ScheduleUserDeletionDialog
          user={summary}
          onClose={() => setDeletionRequest(null)}
          onDone={afterDeletionChange}
        />
      )}
      {summary && deletionRequest && deletionRequest !== "schedule" && (
        <ChangeUserDeletionDialog
          change={deletionRequest}
          user={summary}
          onClose={() => setDeletionRequest(null)}
          onDone={afterDeletionChange}
        />
      )}
    </Modal>
  );
}
