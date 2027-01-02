/** Server-streamed notification feed with exponential-backoff reconnection. Module-level AbortController guarantees at most one active connection across remounts. */

import { useEffect, useRef } from "react";
import { toast } from "sonner";
import { createElement } from "react";
import { timestampDate } from "@bufbuild/protobuf/wkt";
import { useAppDispatch, useAppSelector } from "@/app/hooks";
import { fetchAgents } from "@/features/agents/store/agentsThunks";
import { fetchFile, removeFile } from "@/features/files/store/filesSlice";
import { fetchActiveTimer } from "@/features/projects/store/timeThunks";
import { syncNotesAccess } from "@/features/notes/store/notesThunks";
import { removeNote } from "@/features/notes/store/notesSlice";
import { projectAccessChanged } from "@/features/projects/sync/taskSync";
import {
  contentAccessUrn,
  emitContentAccessChanged,
  movesAccess,
  type ContentAccessAction,
} from "@/features/notifications/contentAccessEmitter";
import { emitContentChanged } from "@/features/notifications/contentChangedEmitter";
import { notificationsApi } from "@/features/notifications/api/notificationsApi";
import {
  addRealtimeNotification,
  markNotificationAsRead,
  markNotificationsReadBySource,
} from "@/features/notifications/store/notificationsSlice";
import {
  recoverNotifications,
  recoverStreamedContent,
  refreshDomainAdminDomains,
  refreshLoadedFiles,
} from "@/features/notifications/store/streamRecovery";
import {
  playNotificationSound,
  shouldPlayNotificationSound,
} from "@/features/notifications/utils/notificationSound";
import { isDocumentVisible } from "@/shared/utils/documentVisibility";
import { watchStream, type StreamWatchdog } from "@/shared/utils/streamWatchdog";
import { listenForReturn } from "@/shared/hooks/useRefreshOnReturn";
import type { SerializedNotification } from "@/features/notifications/store/notificationsSlice";
import { updatePresenceWithCustomStatus } from "@/features/presence/store/presenceSlice";
import { usePresence } from "@/features/presence/hooks/usePresence";
import { emitMentionStateChange, mergeMentionState } from "@/components/mention";
import { invalidateMentionState } from "@/components/mention/mentionStateEmitter";
import { invalidateUrnMetadataCache } from "@/features/search/utils/urnMetadataCache";
import { accessRequestStateToLiveState } from "@/components/mention/accessRequestState";
import { resolveUrnBatched } from "@/components/mention/useBatchedSubjectResolver";
import { MentionAvailability } from "@/components/mention/types";
import { StreamNotificationsResponse_EventType } from "@uniffy/proto/notifications/v1/notifications_pb";
import { AccessRequestState } from "@uniffy/proto/permissions/v1/permissions_pb";
import { ContentType } from "@uniffy/proto/common/v1/common_pb";
import { getState } from "@/app/storeRef";
import { syncStorageEncryption } from "@/config/api";
import { NotificationToast } from "@/features/notifications/components/NotificationToast";
import { applyAccessRequestState, clearContentMembers } from "@/features/permissions";

const MAX_BACKOFF_MS = 30000;
const INITIAL_BACKOFF_MS = 1000;
// Every open tab of the organization hears a changed access default at the same moment.
const ACCESS_DEFAULT_SPREAD_MS = 5000;
const ACCESS_REFRESH_DELAYS_MS = [0, 400, 1200, 3000, 7000] as const;

let _activeController: AbortController | null = null;

export function useNotificationStream() {
  const dispatch = useAppDispatch();
  const organizationId = useAppSelector((s) => s.auth.currentOrganizationId);
  const userId = useAppSelector((s) => s.auth.user?.id);
  const isAuthenticated = useAppSelector((s) => s.auth.isAuthenticated);
  const abortRef = useRef<AbortController | null>(null);

  usePresence(userId ?? "");

  useEffect(() => {
    if (!organizationId || !isAuthenticated) return;

    _activeController?.abort();

    let backoff = INITIAL_BACKOFF_MS;
    let mounted = true;
    // The first READY opens the stream. Every later one follows a gap.
    let mayHaveMissedEvents = false;
    let contentToRecover = false;
    let endWait: (() => void) | null = null;
    let watchdog: StreamWatchdog | null = null;
    const pendingFileUpdates = new Map<string, ReturnType<typeof setTimeout>>();
    const pendingAccessRefreshes = new Map<string, ReturnType<typeof setTimeout>>();
    let pendingTreeRefresh: ReturnType<typeof setTimeout> | null = null;
    const changedDefaults = new Set<ContentType>();
    let pendingDefaultsRefresh: ReturnType<typeof setTimeout> | null = null;
    const notesToSync = new Set<string>();
    let pendingFilesRefresh: ReturnType<typeof setTimeout> | null = null;
    let pendingAgentsRefresh: ReturnType<typeof setTimeout> | null = null;
    let pendingTimerRefresh: ReturnType<typeof setTimeout> | null = null;

    function scheduleApprovedMentionRefresh(urn: string, attempt = 0): void {
      const existing = pendingAccessRefreshes.get(urn);
      if (existing) clearTimeout(existing);
      const delay = ACCESS_REFRESH_DELAYS_MS[attempt];
      if (delay === undefined) return;

      const timer = setTimeout(async () => {
        pendingAccessRefreshes.delete(urn);
        if (!mounted) return;
        const resolved = await resolveUrnBatched(urn, organizationId!, { force: true });
        if (
          mounted &&
          resolved?.availability === MentionAvailability.Restricted &&
          attempt + 1 < ACCESS_REFRESH_DELAYS_MS.length
        ) {
          scheduleApprovedMentionRefresh(urn, attempt + 1);
        }
      }, delay);
      pendingAccessRefreshes.set(urn, timer);
    }

    function reconcile(): void {
      emitContentChanged(null);
      void dispatch(fetchActiveTimer());
      // The seed may have been replaced before this stream could say so, also before its first one.
      if (userId) void syncStorageEncryption(userId);
      if (!mayHaveMissedEvents) return;
      dispatch(recoverNotifications());
      recoverContent();
    }

    function recoverContent(): void {
      // A tab nobody looks at loads its content when they come back to it.
      contentToRecover = !isDocumentVisible();
      if (!contentToRecover) dispatch(recoverStreamedContent());
    }

    function waitToReconnect(): Promise<void> {
      const delay = backoff + Math.random() * 1000;
      backoff = Math.min(backoff * 2, MAX_BACKOFF_MS);
      return new Promise((resolve) => {
        const timer = setTimeout(resolve, delay);
        endWait = () => {
          clearTimeout(timer);
          resolve();
        };
      });
    }

    const reconnectNow = () => {
      backoff = INITIAL_BACKOFF_MS;
      endWait?.();
    };
    const reopen = () => {
      abortRef.current?.abort();
      reconnectNow();
    };
    window.addEventListener("online", reopen);
    const stopListeningForReturn = listenForReturn(() => {
      if (watchdog?.missedHeartbeat()) reopen();
      else reconnectNow();
      if (!contentToRecover) return;
      contentToRecover = false;
      dispatch(recoverStreamedContent());
    });

    async function connect() {
      while (mounted) {
        abortRef.current?.abort();
        abortRef.current = new AbortController();
        _activeController = abortRef.current;
        const attemptWatchdog = watchStream(abortRef.current);
        watchdog = attemptWatchdog;

        try {
          const stream = notificationsApi.streamNotifications(
            { organizationId: organizationId! },
            { signal: abortRef.current.signal },
          );

          for await (const event of stream) {
            if (!mounted) break;
            attemptWatchdog.heard();
            // Only an event proves that the stream works; an open connection does not.
            backoff = INITIAL_BACKOFF_MS;
            if (event.eventType === StreamNotificationsResponse_EventType.READY) {
              reconcile();
              mayHaveMissedEvents = true;
            }
            if (
              event.eventType === StreamNotificationsResponse_EventType.STORAGE_KEY_CHANGED &&
              userId
            ) {
              void syncStorageEncryption(userId);
            }
            if (
              event.eventType === StreamNotificationsResponse_EventType.CONTENT_CHANGED &&
              event.contentChanged
            ) {
              emitContentChanged(event.contentChanged);
            }

            if (
              event.eventType === StreamNotificationsResponse_EventType.NEW_NOTIFICATION &&
              event.notification
            ) {
              const n = event.notification;
              const serialized: SerializedNotification = {
                id: n.id,
                organizationId: n.organizationId,
                userId: n.userId,
                notificationType: n.notificationType,
                title: n.title,
                body: n.body,
                sourceUrn: n.sourceUrn,
                actorId: n.actorId,
                actorName: n.actorName,
                actorAvatarUrl: n.actorAvatarUrl,
                isRead: n.isRead,
                readAt: n.readAt ? timestampDate(n.readAt).toISOString() : null,
                createdAt: n.createdAt
                  ? timestampDate(n.createdAt).toISOString()
                  : new Date().toISOString(),
                expiresAt: n.expiresAt ? timestampDate(n.expiresAt).toISOString() : null,
                metadata: { ...n.metadata },
              };
              dispatch(addRealtimeNotification(serialized));

              const currentState = getState();

              // A chat notification for the channel the user is
              // actively viewing (open + window focused) is already
              // being read: keep it out of the bell and suppress the
              // toast. ChatStreamProvider advances the server cursor.
              const CHAT_URN_PREFIX = "urn:uniffy:content:CHAT:";
              const chatChannelId = serialized.sourceUrn.startsWith(CHAT_URN_PREFIX)
                ? serialized.sourceUrn.slice(CHAT_URN_PREFIX.length)
                : null;
              const activelyViewingChat =
                chatChannelId !== null &&
                chatChannelId === currentState?.chatChannels.activeChannelId &&
                isDocumentVisible();

              if (activelyViewingChat) {
                dispatch(markNotificationsReadBySource(serialized.sourceUrn));
              }

              if (currentState && !activelyViewingChat) {
                const toastEnabled =
                  currentState.settings.effectiveSettings?.notifications.toastEnabled ?? false;
                const isZenMode = currentState.zenMode.isActive;
                const isPanelOpen = currentState.notifications.panelOpen;

                if (toastEnabled && !isZenMode && !isPanelOpen) {
                  const toastId = `notification-${serialized.id}`;
                  toast.custom(
                    (id) =>
                      createElement(NotificationToast, {
                        notification: serialized,
                        toastId: id,
                        onMarkAsRead: (notifId: string) => {
                          dispatch(markNotificationAsRead(notifId));
                        },
                      }),
                    {
                      id: toastId,
                      duration: 5000,
                    },
                  );
                }
              }

              if (currentState) {
                const prefs = currentState.settings.effectiveSettings?.notifications;
                const shouldPlay = shouldPlayNotificationSound({
                  soundEnabled: prefs?.soundEnabled ?? true,
                  activelyViewingChat,
                  presenceStatus: userId ? currentState.presence.statuses[userId] : undefined,
                  quietHoursStart: prefs?.quietHoursStart,
                  quietHoursEnd: prefs?.quietHoursEnd,
                  timezone: currentState.settings.effectiveSettings?.appearance.timezone,
                });
                if (shouldPlay) {
                  playNotificationSound();
                }
              }
            }

            // TIMER_CHANGED: the person's other sessions refetch the one active timer; bursts collapse.
            if (event.eventType === StreamNotificationsResponse_EventType.TIMER_CHANGED) {
              if (pendingTimerRefresh) clearTimeout(pendingTimerRefresh);
              pendingTimerRefresh = setTimeout(() => {
                pendingTimerRefresh = null;
                dispatch(fetchActiveTimer());
              }, 300);
            }

            // FILE_UPDATED: debounce per file so a burst of part-ack events collapses to one refetch.
            if (
              event.eventType === StreamNotificationsResponse_EventType.FILE_UPDATED &&
              event.fileUpdate
            ) {
              const fileId = event.fileUpdate.fileId;
              if (fileId) {
                const existing = pendingFileUpdates.get(fileId);
                if (existing) clearTimeout(existing);
                pendingFileUpdates.set(
                  fileId,
                  setTimeout(() => {
                    pendingFileUpdates.delete(fileId);
                    dispatch(fetchFile(fileId));
                  }, 500),
                );
              }
            }
            if (
              event.eventType === StreamNotificationsResponse_EventType.PRESENCE_CHANGED &&
              event.presenceChanged
            ) {
              const pc = event.presenceChanged;
              const hasCustomStatus = !!(pc.statusEmoji || pc.statusText);
              dispatch(
                updatePresenceWithCustomStatus({
                  userId: pc.userId,
                  status: pc.status,
                  customStatus: hasCustomStatus
                    ? {
                        emoji: pc.statusEmoji,
                        text: pc.statusText,
                        expiresAt: pc.statusExpiresAt
                          ? timestampDate(pc.statusExpiresAt).toISOString()
                          : null,
                      }
                    : undefined,
                }),
              );
            }

            // MENTION_STATE_CHANGED fans out to tag/live-mention projectors.
            if (
              event.eventType === StreamNotificationsResponse_EventType.MENTION_STATE_CHANGED &&
              event.mentionStateChanged
            ) {
              const mc = event.mentionStateChanged;
              if (mc.urn && mc.changes) {
                emitMentionStateChange(mc.urn, mc.changes);
                // The URN metadata cache backs the graph and other resolution
                // consumers; without this a rename keeps the old label until logout.
                invalidateUrnMetadataCache([mc.urn]);
              }
            }

            if (
              event.eventType === StreamNotificationsResponse_EventType.ACCESS_REQUEST_CHANGED &&
              event.accessRequestChanged
            ) {
              const changed = event.accessRequestChanged;
              if (changed.requestedUrn) {
                const canRequestAgainAt = changed.canRequestAgainAt
                  ? timestampDate(changed.canRequestAgainAt).toISOString()
                  : null;
                const patch = accessRequestStateToLiveState(
                  changed.state,
                  changed.requestId || undefined,
                  canRequestAgainAt ?? undefined,
                );
                mergeMentionState(changed.requestedUrn, patch);
                dispatch(
                  applyAccessRequestState({
                    requestedUrn: changed.requestedUrn,
                    state: changed.state,
                    requestId: changed.requestId || null,
                    canRequestAgainAt,
                    requesterHasAccess: changed.state === AccessRequestState.APPROVED,
                  }),
                );
                if (changed.state === AccessRequestState.APPROVED) {
                  scheduleApprovedMentionRefresh(changed.requestedUrn);
                }
              }
            }

            // Tasks or shared views of a project changed. Nobody's access moved, so the
            // member and mention caches stay; only a page that shows the project reads again.
            const accessAction = event.contentAccessChanged?.action as
              | ContentAccessAction
              | undefined;
            if (
              event.eventType === StreamNotificationsResponse_EventType.CONTENT_ACCESS_CHANGED &&
              event.contentAccessChanged &&
              accessAction &&
              !movesAccess(accessAction)
            ) {
              const { contentType, contentId } = event.contentAccessChanged;
              emitContentAccessChanged({ contentType, contentId, action: accessAction });
            }

            // The organization changed the default access of a type, so any of its items may
            // have come or gone.
            if (
              event.eventType === StreamNotificationsResponse_EventType.CONTENT_ACCESS_CHANGED &&
              event.contentAccessChanged &&
              !event.contentAccessChanged.contentId &&
              accessAction &&
              movesAccess(accessAction)
            ) {
              changedDefaults.add(event.contentAccessChanged.contentType);
              pendingDefaultsRefresh ??= setTimeout(() => {
                pendingDefaultsRefresh = null;
                for (const contentType of changedDefaults) {
                  emitContentAccessChanged({
                    contentType,
                    contentId: "",
                    action: "access_mode_changed",
                  });
                }
                changedDefaults.clear();
                recoverContent();
              }, Math.random() * ACCESS_DEFAULT_SPREAD_MS);
            }

            // CONTENT_ACCESS_CHANGED: the user's accessible-content set
            // shifted (shared with them, or content became/ceased
            // OPEN_TO_ORG). Notes keeps a global store, so refresh it
            // regardless of route (off-page shares land too). Other
            // domains fetch per-page and subscribe via
            // useContentAccessRefetch - relay through the emitter.
            if (
              event.eventType === StreamNotificationsResponse_EventType.CONTENT_ACCESS_CHANGED &&
              event.contentAccessChanged?.contentId &&
              accessAction &&
              movesAccess(accessAction)
            ) {
              const { contentType, contentId } = event.contentAccessChanged;
              const action = accessAction;
              // Membership changed server-side, so a cached member list for
              // this content is stale; drop it and let the share dialog refetch.
              dispatch(clearContentMembers({ contentType, contentId }));
              const changedUrn = contentAccessUrn({ contentType, contentId, action });
              if (changedUrn) {
                invalidateMentionState(changedUrn);
                invalidateUrnMetadataCache([changedUrn]);
                const requestStatus = getState()?.accessRequests.byUrn[changedUrn];
                if (action === "revoked" && requestStatus) {
                  dispatch(
                    applyAccessRequestState({
                      ...requestStatus,
                      requesterHasAccess: false,
                    }),
                  );
                }
                void resolveUrnBatched(changedUrn, organizationId!, { force: true });
              }
              if (contentType === ContentType.NOTE) {
                if (action === "revoked") {
                  dispatch(removeNote(contentId));
                } else {
                  // Coalesced: a share of many notes reads each once, not the whole set.
                  notesToSync.add(contentId);
                  if (pendingTreeRefresh) clearTimeout(pendingTreeRefresh);
                  pendingTreeRefresh = setTimeout(() => {
                    pendingTreeRefresh = null;
                    const state = getState();
                    // Without a loaded tree only notes this tab holds need their access read.
                    const noteIds = [...notesToSync].filter(
                      (id) => state?.notesTree.viewerId || state?.notes.notes[id],
                    );
                    notesToSync.clear();
                    if (noteIds.length > 0) void dispatch(syncNotesAccess(noteIds));
                  }, 500);
                }
              }
              if (contentType === ContentType.FILE || contentType === ContentType.FOLDER) {
                if (contentType === ContentType.FILE && action === "revoked") {
                  dispatch(removeFile(contentId));
                }
                if (pendingFilesRefresh) clearTimeout(pendingFilesRefresh);
                pendingFilesRefresh = setTimeout(() => {
                  pendingFilesRefresh = null;
                  dispatch(refreshLoadedFiles());
                }, 500);
              }
              if (contentType === ContentType.AGENT) {
                if (Object.keys(getState()?.agents.agents ?? {}).length > 0) {
                  if (pendingAgentsRefresh) clearTimeout(pendingAgentsRefresh);
                  pendingAgentsRefresh = setTimeout(() => {
                    pendingAgentsRefresh = null;
                    dispatch(fetchAgents());
                  }, 500);
                }
              }
              if (contentType === ContentType.PROJECT) {
                dispatch(projectAccessChanged(contentId, action));
              }
              emitContentAccessChanged({ contentType, contentId, action });
            }

            if (
              event.eventType === StreamNotificationsResponse_EventType.PERMISSIONS_CHANGED &&
              userId
            ) {
              void dispatch(refreshDomainAdminDomains(organizationId!, userId));
            }
          }
        } catch {
          // A dropped stream and one the server ended are both opened again below.
        } finally {
          attemptWatchdog.stop();
        }
        if (!mounted) break;
        mayHaveMissedEvents = true;
        await waitToReconnect();
      }
    }

    connect();

    return () => {
      mounted = false;
      window.removeEventListener("online", reopen);
      stopListeningForReturn();
      endWait?.();
      abortRef.current?.abort();
      if (_activeController === abortRef.current) {
        _activeController = null;
      }
      abortRef.current = null;
      for (const timer of pendingFileUpdates.values()) {
        clearTimeout(timer);
      }
      pendingFileUpdates.clear();
      for (const timer of pendingAccessRefreshes.values()) {
        clearTimeout(timer);
      }
      pendingAccessRefreshes.clear();
      if (pendingDefaultsRefresh) clearTimeout(pendingDefaultsRefresh);
      if (pendingTreeRefresh) clearTimeout(pendingTreeRefresh);
      if (pendingFilesRefresh) clearTimeout(pendingFilesRefresh);
      if (pendingAgentsRefresh) clearTimeout(pendingAgentsRefresh);
      if (pendingTimerRefresh) clearTimeout(pendingTimerRefresh);
    };
  }, [dispatch, organizationId, userId, isAuthenticated]);
}
