import React, { useCallback, useEffect, useMemo, useState } from "react";
import { AppState, StyleSheet, View } from "react-native";
import { router, useFocusEffect } from "expo-router";
import { useAuth } from "@core/providers/AuthContext";
import { useAgents } from "@features/agents/useAgents";
import type { SerializedEvent } from "@features/calendar/calendarSerializer";
import { eventDisplayState } from "@features/calendar/eventDisplay";
import { useEventsInRange } from "@features/calendar/useCalendar";
import { conversationPeopleIds, conversationTitle, dmPeerId } from "@features/chat/chatSerializer";
import type { SerializedChannel } from "@features/chat/chatSerializer";
import { channelIcon } from "@features/chat/components/ChannelRow";
import { useChannels, useUnreadCounts } from "@features/chat/useChat";
import { upcomingEvents } from "@features/home/upcomingEvents";
import { OfflineState } from "@shared/components/OfflineState";
import { PartState } from "@shared/components/PartState";
import { useOffline } from "@shared/hooks/useOffline";
import { usePullRefresh } from "@shared/hooks/usePullRefresh";
import { useReadOnReturn } from "@shared/hooks/useReadOnReturn";
import { NoteMark } from "@features/notes/components/NoteMark";
import { useFolderNames } from "@features/notes/useFolderNames";
import { noteSnippet, useRecentNotes } from "@features/notes/useNotes";
import type { NoteListItem } from "@features/notes/useNotes";
import { useUnreadNotificationCount } from "@features/notifications/useNotifications";
import { ProjectTile } from "@features/projects/components/ProjectIcon";
import { projectStats, tasksDoneLabel } from "@features/projects/projectsSerializer";
import { useProjectShades, useProjectsList } from "@features/projects/useProjects";
import { AppText } from "@shared/components/AppText";
import { Avatar } from "@shared/components/Avatar";
import { HEADER_ICONS } from "@shared/components/headerIcons";
import { IconTile } from "@shared/components/IconTile";
import { ListRow } from "@shared/components/ListRow";
import { PageTitle } from "@shared/components/PageTitle";
import { RetryLine } from "@shared/components/RetryLine";
import { Rows } from "@shared/components/Rows";
import { Screen } from "@shared/components/Screen";
import { ScreenHeader } from "@shared/components/ScreenHeader";
import { ScreenScroll } from "@shared/components/ScreenScroll";
import { SectionHeader } from "@shared/components/SectionHeader";
import { StatusPill } from "@shared/components/StatusPill";
import { useDirectory } from "@shared/directory/useDirectory";
import { parseCalendarDate } from "@shared/lib/dateFormatting";
import { failedWithoutData } from "@shared/lib/failedRead";
import { zonedDayKey } from "@shared/lib/zonedTime";
import { useLiveNames } from "@shared/mentions/mentionStore";
import { openRoute } from "@shared/navigation/openRoute";
import { GUTTER, SPACE } from "@theme/tokens";

// Every row starts with a mark of this width, so the text of all sections lines up.
const MARK = 40;
const UPCOMING_DAYS = 7;
const UPCOMING_EVENTS = 3;
const UNREAD_CHATS = 4;
const PROJECTS = 4;
// Each note carries its body for a preview, so the list stays short.
const RECENT_NOTES = 5;

type UpcomingRow = {
  event: SerializedEvent;
  /** Set on the first event of a day. The rows after it share the stamp. */
  stamp?: { weekday: string; day: number; today: boolean };
};

/** The time at the last visit. The tab stays mounted for days, and so would its greeting. */
function useVisitTime(): [Date, () => void] {
  const [now, setNow] = useState(() => new Date());
  const refresh = useCallback(() => setNow(new Date()), []);
  useFocusEffect(refresh);
  useEffect(() => {
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active") refresh();
    });
    return () => subscription.remove();
  }, [refresh]);
  return [now, refresh];
}

function greetingFor(now: Date, name: string): string {
  const hour = now.getHours();
  const greeting = hour < 12 ? "Good morning" : hour < 17 ? "Good afternoon" : "Good evening";
  return name ? `${greeting}, ${name}` : greeting;
}

function upcomingRows(events: SerializedEvent[], now: Date): UpcomingRow[] {
  const todayKey = zonedDayKey(now);
  let lastDayKey = "";
  return upcomingEvents(events, now, UPCOMING_EVENTS).map(({ event, dayKey }) => {
    if (dayKey === lastDayKey) return { event };
    lastDayKey = dayKey;
    const day = parseCalendarDate(dayKey);
    return {
      event,
      stamp: {
        weekday: day.toLocaleDateString(undefined, { weekday: "short" }),
        day: day.getDate(),
        today: dayKey === todayKey,
      },
    };
  });
}

export function HomeScreen() {
  const { user } = useAuth();
  const [now, refreshTime] = useVisitTime();
  const offline = useOffline();

  const today = zonedDayKey(now);
  const { startIso, endIso } = useMemo(() => {
    const start = parseCalendarDate(today);
    const end = new Date(start);
    end.setDate(end.getDate() + UPCOMING_DAYS);
    return { startIso: start.toISOString(), endIso: end.toISOString() };
  }, [today]);

  const eventsQuery = useEventsInRange(startIso, endIso);
  const notesQuery = useRecentNotes(RECENT_NOTES);
  const projectsQuery = useProjectsList();
  // The server does not tell when a project was deleted.
  useReadOnReturn(projectsQuery);
  const shades = useProjectShades();
  const {
    channels,
    isLoading: channelsLoading,
    isError: channelsFailed,
    refetch: refetchChannels,
  } = useChannels();
  const unreadQuery = useUnreadCounts();
  const agents = useAgents().data ?? [];
  const notificationsQuery = useUnreadNotificationCount();

  const upcoming = useMemo(
    () => upcomingRows(eventsQuery.data ?? [], now),
    [eventsQuery.data, now],
  );
  const unreadChats = useMemo(
    () => channels.filter((channel) => channel.unreadCount > 0).slice(0, UNREAD_CHATS),
    [channels],
  );
  const chatsMissing =
    (channelsFailed && channels.length === 0) ||
    failedWithoutData(unreadQuery) ||
    (offline && (channelsLoading || unreadQuery.isPending));
  const notes = notesQuery.data ?? [];
  const liveNames = useLiveNames(notes.map((note) => note.snippet));
  const snippetOf = (note: NoteListItem) => noteSnippet(liveNames(note.snippet), note.title);
  const folderNames = useFolderNames(
    notes.flatMap((note) => (!snippetOf(note) && note.parentId ? [note.parentId] : [])),
  );
  const projects = projectsQuery.data?.slice(0, PROJECTS) ?? [];

  const refresh = usePullRefresh(() => {
    refreshTime();
    return Promise.allSettled([
      eventsQuery.refetch(),
      notesQuery.refetch(),
      projectsQuery.refetch(),
      refetchChannels(),
      unreadQuery.refetch(),
      notificationsQuery.refetch(),
    ]);
  });

  const fullName = user?.fullName || user?.username || "";
  const firstName = fullName.trim().split(/\s+/)[0] ?? "";

  return (
    <Screen
      header={
        <ScreenHeader
          variant="root"
          compact
          title="Home"
          titleOnScroll
          leading={{
            element: <Avatar name={fullName || "?"} avatarUrl={user?.avatarUrl} size={36} />,
            onPress: () => router.push("/you"),
            label: "Profile and settings",
          }}
          actions={[
            {
              key: "library",
              label: "Library",
              icon: HEADER_ICONS.library,
              onPress: () => router.push("/library"),
            },
            {
              key: "notifications",
              label: "Notifications",
              icon: HEADER_ICONS.notifications,
              badge: notificationsQuery.data ?? 0,
              onPress: () => router.push("/notifications"),
            },
          ]}
        />
      }
    >
      <ScreenScroll refresh={refresh}>
        <View>
          <PageTitle>{greetingFor(now, firstName)}</PageTitle>
          <AppText variant="subhead" tone="secondary" style={styles.date}>
            {parseCalendarDate(today).toLocaleDateString(undefined, {
              weekday: "long",
              month: "long",
              day: "numeric",
            })}
          </AppText>
        </View>

        {offline && !eventsQuery.data && !notesQuery.data && !projectsQuery.data ? (
          <OfflineState />
        ) : (
          <>
            {unreadChats.length > 0 || chatsMissing ? (
              <Section
                title="Unread chats"
                onSeeAll={() => openRoute("/chat")}
                missing={
                  <RetryLine
                    text="Chats could not be loaded"
                    onRetry={() => Promise.all([refetchChannels(), unreadQuery.refetch()])}
                  />
                }
              >
                {unreadChats.map((channel) => (
                  <ChatRow
                    key={channel.id}
                    channel={channel}
                    viewerId={user?.id ?? ""}
                    agentEmoji={agents.find((agent) => agent.id === channel.agentId)?.avatarEmoji}
                  />
                ))}
              </Section>
            ) : null}

            <Section
              title="Upcoming"
              onSeeAll={() => openRoute("/calendar")}
              missing={
                eventsQuery.data ? undefined : (
                  <PartState query={eventsQuery} what="Events" leading="tile" />
                )
              }
              empty="Nothing planned for the next 7 days"
            >
              {upcoming.map(({ event, stamp }) => (
                <EventRow key={`${event.id}:${event.startTime}`} event={event} stamp={stamp} />
              ))}
            </Section>

            <Section
              title="Recent notes"
              onSeeAll={() => openRoute("/notes")}
              missing={
                notesQuery.data ? undefined : (
                  <PartState query={notesQuery} what="Notes" leading="tile" />
                )
              }
              empty="Notes you write show up here"
            >
              {notes.map((note) => (
                <ListRow
                  key={note.id}
                  leading={<NoteMark icon={note.icon} />}
                  title={note.title || "Untitled"}
                  subtitle={snippetOf(note) || folderNames[note.parentId ?? ""] || "No text yet"}
                  meta={note.editedAt}
                  onPress={() => router.push(`/notes/${note.id}`)}
                />
              ))}
            </Section>

            <Section
              title="Projects"
              onSeeAll={() => openRoute("/projects")}
              missing={
                projectsQuery.data ? undefined : (
                  <PartState query={projectsQuery} what="Projects" leading="tile" />
                )
              }
              empty="Projects you join show up here"
            >
              {projects.map((project) => (
                <ListRow
                  key={project.id}
                  leading={<ProjectTile icon={project.icon} color={shades[project.id]} />}
                  title={project.name}
                  subtitle={tasksDoneLabel(projectStats(project))}
                  onPress={() => router.push(`/projects/${project.id}`)}
                />
              ))}
            </Section>
          </>
        )}
      </ScreenScroll>
    </Screen>
  );
}

function Section({
  title,
  onSeeAll,
  missing,
  empty,
  children,
}: {
  title: string;
  onSeeAll: () => void;
  /** Stands for the rows while they are not here. */
  missing?: React.ReactNode;
  empty?: string;
  children: React.ReactNode[];
}) {
  return (
    <View>
      <SectionHeader title={title} action={{ label: "See all", onPress: onSeeAll }} />
      {children.length > 0 ? (
        <Rows>{children}</Rows>
      ) : (
        (missing ?? <ListRow title={empty ?? ""} titleLines={2} muted separator={false} />)
      )}
    </View>
  );
}

function ChatRow({
  channel,
  viewerId,
  agentEmoji,
}: {
  channel: SerializedChannel;
  viewerId: string;
  agentEmoji: string | undefined;
}) {
  const { byId } = useDirectory(
    useMemo(() => conversationPeopleIds(channel, viewerId), [channel, viewerId]),
  );
  const peer = byId.get(dmPeerId(channel, viewerId) ?? "");
  const name = conversationTitle(channel, viewerId, (id) => byId.get(id)?.name);
  return (
    <ListRow
      leading={
        channel.channelType === "DIRECT" ? (
          <Avatar
            name={name}
            avatarUrl={peer?.avatarUrl}
            size={MARK}
            isAgent={channel.isAgentDm}
            emoji={agentEmoji}
          />
        ) : (
          <IconTile icon={channelIcon(channel)} />
        )
      }
      title={name}
      unread
      badge={channel.unreadCount}
      badgeTone={channel.mentionCount > 0 ? "alert" : "accent"}
      onPress={() => router.push(`/chat/${channel.id}`)}
    />
  );
}

function EventRow({ event, stamp }: UpcomingRow) {
  const display = eventDisplayState(event);
  const facts = [
    event.isAllDay ? "All day" : event.startTimeFormatted,
    event.isAllDay ? null : event.duration,
    event.location,
  ];
  return (
    <ListRow
      leading={<DayStamp stamp={stamp} />}
      title={display.title}
      muted={display.cancelled}
      titleAccessory={
        display.cancelled ? (
          <StatusPill label="Cancelled" />
        ) : display.tentative ? (
          <StatusPill label="Tentative" />
        ) : undefined
      }
      subtitle={facts.filter(Boolean).join(" \u00b7 ")}
      onPress={() => router.push(`/calendar/${event.id}`)}
    />
  );
}

function DayStamp({ stamp }: Pick<UpcomingRow, "stamp">) {
  const tone = stamp?.today ? "accent" : "primary";
  return (
    <View style={styles.day}>
      {stamp ? (
        <>
          <AppText variant="caption" tone={stamp.today ? "accent" : "secondary"} numberOfLines={1}>
            {stamp.weekday}
          </AppText>
          <AppText variant="headline" tone={tone}>
            {stamp.day}
          </AppText>
        </>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  date: { paddingHorizontal: GUTTER, marginTop: SPACE.xxs },
  // Wider than the mark, so a long weekday fits, and pulled back into its column.
  day: { width: 44, marginHorizontal: (MARK - 44) / 2, alignItems: "center" },
});
