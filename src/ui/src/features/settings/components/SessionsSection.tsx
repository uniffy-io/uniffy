import { useEffect } from "react";
import { Desktop, DeviceMobile, Globe, SignOut, SpinnerGap } from "@phosphor-icons/react";
import { useAppDispatch, useAppSelector } from "@/app/hooks";
import { StatusPill } from "@/components/ui/status-pill";
import { Notice } from "@/components/ui/notice";
import { SettingGroup, SettingGroupSkeleton, EmptyCard } from "@/components/ui/settings";
import { PageSection } from "@/components/ui/page";
import { Button } from "@/components/ui/button";
import {
  fetchSessions,
  revokeSession,
  revokeOtherSessions,
  clearSessionsError,
} from "@/features/settings/store/sessionsSlice";
import { formatRelativeTime } from "@/shared/utils/dateFormatting";

function getDeviceIcon(deviceLabel: string) {
  const lower = deviceLabel.toLowerCase();
  if (
    lower.includes("android") ||
    lower.includes("ios") ||
    lower.includes("iphone") ||
    lower.includes("ipad")
  ) {
    return DeviceMobile;
  }
  if (lower.includes("unknown")) {
    return Globe;
  }
  return Desktop;
}

export function SessionsSection() {
  const dispatch = useAppDispatch();
  const { sessions, loading, revoking, revokingAll, error } = useAppSelector(
    (state) => state.sessions,
  );

  useEffect(() => {
    dispatch(fetchSessions());
  }, [dispatch]);

  const otherSessionCount = sessions.filter((s) => !s.isCurrent).length;

  return (
    <PageSection
      title="Active sessions"
      actions={
        otherSessionCount > 0 && (
          <Button
            variant="destructive"
            size="md"
            onClick={() => dispatch(revokeOtherSessions())}
            loading={revokingAll}
          >
            Sign out all others
          </Button>
        )
      }
    >
      {error && (
        <Notice
          tone="danger"
          action={
            <Button variant="outline" size="sm" onClick={() => dispatch(clearSessionsError())}>
              Dismiss
            </Button>
          }
        >
          {error}
        </Notice>
      )}

      {loading ? (
        <SettingGroupSkeleton rows={2} />
      ) : sessions.length === 0 ? (
        <EmptyCard title="No active sessions" />
      ) : (
        <SettingGroup>
          {sessions.map((session) => {
            const DeviceIcon = getDeviceIcon(session.deviceLabel);
            const isRevoking = revoking === session.id;

            return (
              <div key={session.id} className="flex items-center gap-3 px-4 py-3 md:px-5">
                <DeviceIcon className="w-5 h-5 text-muted-foreground flex-shrink-0" />

                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="text-sm font-medium text-foreground truncate">
                      {session.deviceLabel}
                    </span>
                    {session.isCurrent && <StatusPill tone="success">This device</StatusPill>}
                  </div>
                  <div className="text-sm text-muted-foreground">
                    Active {formatRelativeTime(session.lastActivity)}
                  </div>
                </div>

                {!session.isCurrent && (
                  <button
                    onClick={() => dispatch(revokeSession(session.id))}
                    disabled={isRevoking || revokingAll}
                    className="p-1.5 rounded-md text-muted-foreground hover-destructive disabled:opacity-50 transition-colors"
                    title="Revoke session"
                  >
                    {isRevoking ? (
                      <SpinnerGap className="w-4 h-4 animate-spin" />
                    ) : (
                      <SignOut className="w-4 h-4" />
                    )}
                  </button>
                )}
              </div>
            );
          })}
        </SettingGroup>
      )}
    </PageSection>
  );
}
