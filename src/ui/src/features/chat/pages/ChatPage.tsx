import { clearUnreadSeparator } from "@/features/chat/store/chatMessagesSlice";
import { Suspense, useEffect, useCallback, useRef, useState, type ReactNode } from "react";
import { useParams, useLocation, useNavigate } from "react-router-dom";
import { useDocumentTitle } from "@/shared/hooks/useDocumentTitle";
import { useBreakpoint } from "@/shared/hooks/useBreakpoint";
import { lazyImport } from "@/shared/utils/lazyImport";
import { useShortcutHandler } from "@/features/settings";
import { AppHeader } from "@/components/layout/AppHeader";
import { PageLoader } from "@/components/feedback/PageLoader";
import { useAppSelector, useAppDispatch } from "@/app/hooks";
import { cn } from "@/shared/utils/cn";
import { ChatLayout } from "@/features/chat/components/ChatLayout";
import { ChatSidebar } from "@/features/chat/components/sidebar/ChatSidebar";
import { ChannelView } from "@/features/chat/components/channel/ChannelView";
import { ChatDialogs } from "@/features/chat/components/modals/ChatDialogs";
import {
  selectChannels,
  selectChannelsLoaded,
  setActiveChannel,
  clearManualUnread,
} from "@/features/chat/store/chatChannelsSlice";
import { recordRecentItem } from "@/features/search/utils/recentItems";
import { SearchResultType } from "@uniffy/proto/search/v1/search_pb";
import {
  toggleSidebar,
  collapseSidebar,
  deactivateSplit,
  setFocusedPane,
  openThreadPanel,
  closeThreadPanel,
  closeResourcePanel,
  selectThreadPane,
} from "@/features/chat/store/chatUiSlice";
import { setActiveThread } from "@/features/chat/store/chatThreadsSlice";
import { clearSplitChannel } from "@/features/chat/store/chatChannelsSlice";
import {
  initializeChat,
  hydrateChat,
  fetchMessages,
  fetchChannel,
  resolveThreadForMessage,
  jumpToChannelMessage,
} from "@/features/chat/store/chatThunks";
import { getChannelDisplayName, getDmDisplayName } from "@/features/chat/utils/channelDisplay";
import {
  saveLastOpenedChannel,
  loadLastOpenedChannel,
  clearLastOpenedChannel,
} from "@/features/chat/utils/lastOpenedChannel";
import { chooseChatLanding } from "@/features/chat/utils/landing";
import { WrongOrganizationNotice } from "@/features/auth/components/WrongOrganizationNotice";
import { useContentOrganizationResolver } from "@/features/auth/hooks/useContentOrganizationResolver";
import { buildUrn, UrnType } from "@/shared/utils/urn";
import { parseUuid } from "@/shared/utils/uuid";
import "@/features/chat/styles/chat.css";

const ThreadPanel = lazyImport(
  () => import("@/features/chat/components/thread/ThreadPanel"),
  "ThreadPanel",
);
const ResourcePanel = lazyImport(
  () => import("@/features/chat/components/channel/ResourcePanel"),
  "ResourcePanel",
);
const ThreadsInbox = lazyImport(
  () => import("@/features/chat/components/thread/ThreadsInbox"),
  "ThreadsInbox",
);
const UnreadsView = lazyImport(
  () => import("@/features/chat/components/unreads/UnreadsView"),
  "UnreadsView",
);
const DraftsView = lazyImport(
  () => import("@/features/chat/components/drafts/DraftsView"),
  "DraftsView",
);

function DeferredChatSurface({ children }: { children: ReactNode }) {
  return <Suspense fallback={<PageLoader className="h-full min-h-0" />}>{children}</Suspense>;
}

function routeSnapshotIsCurrent(pathname: string): boolean {
  // BrowserRouter writes history before a concurrent route render commits.
  return pathname === window.location.pathname;
}

export function ChatPage() {
  const dispatch = useAppDispatch();
  const { channelId: channelSegment } = useParams<{ channelId: string }>();
  const channelId = parseUuid(channelSegment);
  const location = useLocation();
  const navigate = useNavigate();
  // Keyed by organization, so a switch made on this route from a link into another one starts over.
  const initializedForRef = useRef<string | null | undefined>(undefined);
  const hydratedForRef = useRef<string | null | undefined>(undefined);
  const landingNavigationStartedRef = useRef(false);
  const channelRequestRef = useRef<string | null>(null);
  const { isMobile, isMobileOrTablet } = useBreakpoint();

  const organizationId = useAppSelector((state) => state.auth.currentOrganizationId);
  const userId = useAppSelector((state) => state.auth.user?.id);
  const currentUserName = useAppSelector((state) => state.auth.user?.fullName ?? "");
  const channels = useAppSelector(selectChannels);
  const channelsLoaded = useAppSelector(selectChannelsLoaded);
  const channelRevision = useAppSelector(
    (state) =>
      `${state.chatChannels.revision}:${state.chatChannels.revisionsById[channelId ?? ""] ?? 0}`,
  );
  const channelInStore = useAppSelector((state) =>
    channelId ? !!state.chatChannels.byId[channelId] : false,
  );
  const routeChannel = useAppSelector((state) =>
    channelId ? state.chatChannels.byId[channelId] : undefined,
  );
  const channelMessagesSettled = useAppSelector((state) =>
    channelId
      ? state.chatMessages.idsByChannel[channelId] !== undefined ||
        !!state.chatMessages.initialLoadFailedByChannel[channelId]
      : false,
  );
  const currentPath = location.pathname;
  const isChatIndexRoute = !channelId && currentPath === "/chat";
  const isThreadsInboxRoute = !channelId && currentPath === "/chat/threads";
  const isUnreadsRoute = !channelId && currentPath === "/chat/unreads";
  const isDraftsRoute = !channelId && currentPath === "/chat/drafts";

  // A channel that failed to load in this organization may sit in another one of the user's.
  const [channelFailure, setChannelFailure] = useState<{
    channelId: string;
    organizationId: string;
  } | null>(null);
  const failedChannelId =
    channelId &&
    !channelInStore &&
    channelFailure?.channelId === channelId &&
    channelFailure.organizationId === organizationId
      ? channelId
      : null;
  const channelUrn = channelId ? buildUrn(UrnType.CHAT, channelId) : null;
  const { match: channelOrganization, status: channelResolution } = useContentOrganizationResolver(
    channelUrn,
    failedChannelId !== null,
  );

  useEffect(() => {
    if (channelInStore) {
      channelRequestRef.current = null;
      return;
    }
    if (!channelId || !organizationId || !channelsLoaded || !routeSnapshotIsCurrent(currentPath))
      return;
    const key = `${organizationId}:${userId}:${channelId}:${channelRevision}`;
    if (channelRequestRef.current === key) return;
    channelRequestRef.current = key;
    void dispatch(fetchChannel(channelId))
      .unwrap()
      .catch(() => {
        if (channelRequestRef.current !== key || !routeSnapshotIsCurrent(currentPath) || !userId)
          return;
        setChannelFailure({ channelId, organizationId });
      });
  }, [
    channelId,
    channelRevision,
    organizationId,
    userId,
    channelInStore,
    channelsLoaded,
    currentPath,
    dispatch,
  ]);

  const leaveUnopenableChannel = useCallback(() => {
    if (organizationId && userId) clearLastOpenedChannel(organizationId, userId);
    navigate("/chat", { replace: true });
  }, [organizationId, userId, navigate]);

  useEffect(() => {
    if (channelSegment && !channelId) navigate("/chat", { replace: true });
  }, [channelSegment, channelId, navigate]);

  // No other organization holds the channel, so the route goes as it always did.
  useEffect(() => {
    if (
      failedChannelId &&
      channelResolution === "done" &&
      !channelOrganization &&
      routeSnapshotIsCurrent(currentPath)
    ) {
      leaveUnopenableChannel();
    }
  }, [
    failedChannelId,
    channelResolution,
    channelOrganization,
    currentPath,
    leaveUnopenableChannel,
  ]);

  useEffect(() => {
    if (
      landingNavigationStartedRef.current ||
      !isChatIndexRoute ||
      !routeSnapshotIsCurrent(currentPath) ||
      !channelsLoaded ||
      !organizationId ||
      !userId
    ) {
      return;
    }

    const lastOpenedId = loadLastOpenedChannel(organizationId, userId);
    const landingId = chooseChatLanding(channels, lastOpenedId);
    if (lastOpenedId && landingId !== lastOpenedId) {
      clearLastOpenedChannel(organizationId, userId);
    }
    if (landingId) {
      landingNavigationStartedRef.current = true;
      navigate(`/chat/${landingId}`, { replace: true });
    }
  }, [isChatIndexRoute, currentPath, channelsLoaded, channels, organizationId, userId, navigate]);

  useEffect(() => {
    if (
      channelId &&
      routeSnapshotIsCurrent(currentPath) &&
      channelInStore &&
      organizationId &&
      userId
    ) {
      saveLastOpenedChannel(organizationId, userId, channelId);
    }
  }, [channelId, channelInStore, organizationId, userId, currentPath]);

  useEffect(() => {
    if (!routeSnapshotIsCurrent(currentPath) || !organizationId || !userId || !routeChannel) {
      return;
    }
    recordRecentItem(organizationId, userId, {
      urn: `urn:uniffy:content:${routeChannel.isAgentDm ? "AGENT_CHAT" : "CHAT"}:${routeChannel.id}`,
      title:
        routeChannel.channelType === "DIRECT" || routeChannel.channelType === "GROUP_DM"
          ? getDmDisplayName(routeChannel, currentUserName)
          : getChannelDisplayName(routeChannel),
      type: routeChannel.isAgentDm ? SearchResultType.AGENT_CHAT : SearchResultType.CHAT,
      url: `/chat/${routeChannel.id}`,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- record once per channel visit, not on every unread/activity mutation of the row
  }, [organizationId, userId, routeChannel?.id, currentPath]);

  const threadPanelOpen = useAppSelector((state) => state.chatUi.threadPanelOpen);
  const resourcePanelOpen = useAppSelector((state) => state.chatUi.resourcePanelOpen);
  const activeThreadId = useAppSelector((state) => state.chatThreads.activeThreadId);
  const splitActive = useAppSelector((state) => state.chatUi.splitActive);
  const threadPane = useAppSelector(selectThreadPane);
  const splitChannelId = useAppSelector((state) => state.chatChannels.splitChannelId);
  const focusedPane = useAppSelector((state) => state.chatUi.focusedPane);
  const pageTitle = isThreadsInboxRoute
    ? "Threads"
    : isUnreadsRoute
      ? "Unreads"
      : isDraftsRoute
        ? "Drafts"
        : routeChannel
          ? routeChannel.channelType === "DIRECT" || routeChannel.channelType === "GROUP_DM"
            ? getDmDisplayName(routeChannel, currentUserName)
            : `#${getChannelDisplayName(routeChannel)}`
          : "Chat";
  useDocumentTitle(pageTitle);

  const handleToggleSidebar = useCallback(() => {
    dispatch(toggleSidebar());
  }, [dispatch]);
  useShortcutHandler("app.toggleSidebar", handleToggleSidebar);

  const hashMessageId = location.hash.replace("#", "") || undefined;

  useEffect(() => {
    if (initializedForRef.current === organizationId) return;
    initializedForRef.current = organizationId;
    dispatch(initializeChat());
  }, [dispatch, organizationId]);

  useEffect(() => {
    if (
      hydratedForRef.current === organizationId ||
      !routeSnapshotIsCurrent(currentPath) ||
      !channelsLoaded
    ) {
      return;
    }
    if (channelId && channelInStore && !channelMessagesSettled) return;
    if (isChatIndexRoute && channels.length > 0) return;
    hydratedForRef.current = organizationId;
    dispatch(hydrateChat());
  }, [
    dispatch,
    organizationId,
    currentPath,
    channelsLoaded,
    channelId,
    channelInStore,
    channelMessagesSettled,
    isChatIndexRoute,
    channels.length,
  ]);

  useEffect(() => {
    if (isMobile && channelId) {
      dispatch(collapseSidebar());
    }
  }, [dispatch, channelId, isMobile]);

  useEffect(() => {
    if (!channelId || !routeSnapshotIsCurrent(currentPath) || !channelInStore) return;

    dispatch(setActiveChannel(channelId));
    // Opening the channel is what ends a manual unread, and it has to land
    // before the load below decides whether to mark the channel read.
    dispatch(clearManualUnread(channelId));
    dispatch(clearUnreadSeparator(channelId));
    // With a hash the deep-link effect below loads the window around the target instead.
    if (!hashMessageId) {
      dispatch(fetchMessages({ channelId }));
    }
  }, [channelId, channelInStore, hashMessageId, dispatch, currentPath]);

  const hashHandledRef = useRef<string | null>(null);
  useEffect(() => {
    if (!hashMessageId || !channelId || !routeSnapshotIsCurrent(currentPath) || !channelInStore) {
      return;
    }
    // Keyed on the history entry so clicking the same search result twice jumps again.
    const target = `${location.key}:${channelId}#${hashMessageId}`;
    if (hashHandledRef.current === target) return;
    hashHandledRef.current = target;

    (async () => {
      const result = await dispatch(
        resolveThreadForMessage({ channelId, messageId: hashMessageId }),
      ).unwrap();

      if (result) {
        dispatch(setActiveThread(result.rootMessageId));
        dispatch(openThreadPanel());
      }
      // Thread replies never appear in the channel list, so the list scrolls to their root.
      const listTarget = result ? result.rootMessageId : hashMessageId;
      await dispatch(jumpToChannelMessage({ channelId, messageId: listTarget }));
    })();
  }, [hashMessageId, channelId, channelInStore, location.key, currentPath, dispatch]);

  useEffect(() => {
    if (splitChannelId) {
      dispatch(clearUnreadSeparator(splitChannelId));
      dispatch(clearManualUnread(splitChannelId));
      dispatch(fetchMessages({ channelId: splitChannelId }));
    }
  }, [splitChannelId, dispatch]);

  const handleCloseSplit = useCallback(() => {
    dispatch(deactivateSplit());
    dispatch(clearSplitChannel());
  }, [dispatch]);

  // In split screen the owning ChannelView hosts the thread as a slide-over.
  const threadInPane = !!threadPane && !isMobileOrTablet;

  const rightPanelKind =
    threadPanelOpen && activeThreadId && !threadInPane
      ? "thread"
      : resourcePanelOpen
        ? "resources"
        : null;

  const handleCloseRightPanel = useCallback(() => {
    if (rightPanelKind === "thread") dispatch(closeThreadPanel());
    else if (rightPanelKind === "resources") dispatch(closeResourcePanel());
  }, [dispatch, rightPanelKind]);

  const rightPanel =
    rightPanelKind === "thread"
      ? {
          node: (
            <DeferredChatSurface>
              <ThreadPanel />
            </DeferredChatSurface>
          ),
          label: "Thread panel",
          onClose: handleCloseRightPanel,
        }
      : rightPanelKind === "resources"
        ? {
            node: (
              <DeferredChatSurface>
                <ResourcePanel />
              </DeferredChatSurface>
            ),
            label: "Channel resources",
            onClose: handleCloseRightPanel,
          }
        : null;

  const splitView =
    splitActive && splitChannelId ? (
      <div
        className={cn("h-full", focusedPane === "right" && "ring-1 ring-inset ring-primary/30")}
        onMouseDown={() => dispatch(setFocusedPane("right"))}
      >
        <ChannelView
          channelId={splitChannelId}
          pane="right"
          showCloseButton
          onClose={handleCloseSplit}
        />
      </div>
    ) : null;

  const mainContent = isThreadsInboxRoute ? (
    <DeferredChatSurface>
      <ThreadsInbox />
    </DeferredChatSurface>
  ) : isUnreadsRoute ? (
    <DeferredChatSurface>
      <UnreadsView />
    </DeferredChatSurface>
  ) : isDraftsRoute ? (
    <DeferredChatSurface>
      <DraftsView />
    </DeferredChatSurface>
  ) : channelUrn && failedChannelId && channelOrganization ? (
    <WrongOrganizationNotice
      urn={channelUrn}
      organization={channelOrganization}
      path={`${currentPath}${location.search}${location.hash}`}
      onDismiss={leaveUnopenableChannel}
      tone="card"
    />
  ) : channelResolution === "resolving" ? (
    <PageLoader className="h-full min-h-0 bg-surface" />
  ) : (
    <div
      className={cn(
        "h-full",
        splitActive && focusedPane === "left" && "ring-1 ring-inset ring-primary/30",
      )}
      onMouseDown={() => splitActive && dispatch(setFocusedPane("left"))}
    >
      <ChannelView
        channelId={channelId}
        pane="left"
        onFocus={() => splitActive && dispatch(setFocusedPane("left"))}
      />
    </div>
  );

  return (
    <>
      <AppHeader />
      <ChatLayout
        sidebar={<ChatSidebar />}
        channelView={mainContent}
        splitView={splitView}
        rightPanel={rightPanel}
      />
      <ChatDialogs />
    </>
  );
}
