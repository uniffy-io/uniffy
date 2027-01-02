import React, { useState } from "react";
import { Alert, StyleSheet, View } from "react-native";
import {
  At,
  BellSimple,
  ChatText,
  Key,
  Megaphone,
  PencilSimple,
  ShareNetwork,
} from "phosphor-react-native";
import type { Icon as PhosphorIcon } from "phosphor-react-native";
import type { AttendeeStatus } from "@uniffy/proto/cal/v1/calendar_pb";
import { RSVP_OPTIONS } from "@features/calendar/rsvp";
import { useUpdateAttendeeStatus } from "@features/calendar/useCalendarMutations";
import { usePullRefresh } from "@shared/hooks/usePullRefresh";
import type {
  NotificationIconKind,
  SerializedNotification,
} from "@features/notifications/notificationSerializer";
import {
  useDeleteNotification,
  useMarkAllNotificationsRead,
  useMarkNotificationRead,
  useNotifications,
} from "@features/notifications/useNotifications";
import { useLiveNotification } from "@features/notifications/useLiveNotification";
import { ActionSheet } from "@shared/components/ActionSheet";
import { AppText } from "@shared/components/AppText";
import { Avatar } from "@shared/components/Avatar";
import { Button } from "@shared/components/Button";
import { ControlRow } from "@shared/components/ControlRow";
import { EmptyState } from "@shared/components/EmptyState";
import { HEADER_ICONS } from "@shared/components/headerIcons";
import { IconTile } from "@shared/components/IconTile";
import { ListRow } from "@shared/components/ListRow";
import { LoadingState } from "@shared/components/LoadingState";
import { Screen } from "@shared/components/Screen";
import { ScreenHeader } from "@shared/components/ScreenHeader";
import { ScreenList } from "@shared/components/ScreenList";
import { SegmentedControl } from "@shared/components/SegmentedControl";
import { useTheme } from "@shared/hooks/useTheme";
import { CONTENT_ICONS } from "@shared/lib/contentIcons";
import { readState } from "@shared/lib/failedRead";
import { userFacingError } from "@shared/lib/userFacingError";
import { openRoute } from "@shared/navigation/openRoute";
import { softFill } from "@theme/contrast";
import { SPACE } from "@theme/tokens";

const ICONS: Record<NotificationIconKind, PhosphorIcon> = {
  share: ShareNetwork,
  mention: At,
  edit: PencilSimple,
  calendar: CONTENT_ICONS.CALENDAR_EVENT,
  task: CONTENT_ICONS.TASK,
  chat: CONTENT_ICONS.CHAT,
  comment: ChatText,
  permission: Key,
  system: Megaphone,
};

const MARK = 40;
const BADGE = 22;

type Tab = "all" | "unread";

export function NotificationsScreen() {
  const [tab, setTab] = useState<Tab>("all");
  const [chosen, setChosen] = useState<SerializedNotification | null>(null);
  const feed = useNotifications(tab === "unread");
  const refresh = usePullRefresh(feed.refetch);
  const markRead = useMarkNotificationRead();
  const markAllRead = useMarkAllNotificationsRead();
  const deleteNotification = useDeleteNotification();
  const updateAttendeeStatus = useUpdateAttendeeStatus();
  const unreadCount = feed.data?.unreadCount ?? 0;

  const open = (item: SerializedNotification) => {
    if (!item.isRead) markRead.mutate(item.id);
    if (item.route) openRoute(item.route);
  };

  const respond = (item: SerializedNotification, status: AttendeeStatus) => {
    if (!item.eventId) return;
    updateAttendeeStatus.mutate(
      { eventId: item.eventId, status },
      {
        onSuccess: () => {
          if (!item.isRead) markRead.mutate(item.id);
        },
        onError: (error) =>
          Alert.alert("Could not respond", userFacingError(error, "Your answer was not saved.")),
      },
    );
  };

  return (
    <Screen
      header={
        <ScreenHeader
          title="Notifications"
          actions={[
            {
              key: "read-all",
              label: "Mark all as read",
              icon: HEADER_ICONS.markRead,
              disabled: unreadCount === 0 || markAllRead.isPending,
              onPress: () => markAllRead.mutate(),
            },
          ]}
        />
      }
    >
      <ScreenList
        data={feed.data?.notifications}
        keyExtractor={(item) => item.id}
        controlRow={
          <ControlRow>
            <SegmentedControl
              items={[
                { value: "all", label: "All" },
                { value: "unread", label: "Unread", count: unreadCount },
              ]}
              value={tab}
              onChange={setTab}
            />
          </ControlRow>
        }
        renderItem={({ item }) => (
          <NotificationRow
            item={item}
            onPress={() => open(item)}
            onLongPress={setChosen}
            respondBusy={updateAttendeeStatus.isPending}
            onRespond={item.eventId ? (status) => respond(item, status) : undefined}
          />
        )}
        state={readState(feed)}
        loading={<LoadingState leading="person" />}
        onRetry={() => void feed.refetch()}
        refresh={refresh}
        empty={
          tab === "unread" ? (
            <EmptyState icon={BellSimple} title="All caught up" text="Nothing is unread." />
          ) : (
            <EmptyState
              icon={BellSimple}
              title="No notifications yet"
              text="Mentions, shares and reminders show up here."
            />
          )
        }
      />
      <ActionSheet
        visible={chosen !== null}
        onClose={() => setChosen(null)}
        title={chosen?.actorName || chosen?.title || "Notification"}
        subtitle={chosen?.actorName ? chosen.title : undefined}
        actions={
          chosen
            ? [
                ...(chosen.isRead
                  ? []
                  : [
                      {
                        icon: HEADER_ICONS.markRead,
                        label: "Mark as read",
                        onPress: () => markRead.mutate(chosen.id),
                      },
                    ]),
                {
                  icon: HEADER_ICONS.trash,
                  label: "Delete",
                  isDanger: true,
                  onPress: () => deleteNotification.mutate(chosen.id),
                },
              ]
            : []
        }
      />
    </Screen>
  );
}

function NotificationRow({
  item,
  onPress,
  onLongPress,
  onRespond,
  respondBusy,
}: {
  item: SerializedNotification;
  onPress: () => void;
  onLongPress: (shown: SerializedNotification) => void;
  onRespond?: (status: AttendeeStatus) => void;
  respondBusy: boolean;
}) {
  // The titles of the server start with the verb: "Sent you a message".
  const shown = useLiveNotification(item);
  const { actorName, title, body } = shown;
  return (
    <ListRow
      leading={<NotificationMark item={item} />}
      leadingAlign="top"
      title={actorName || title}
      titleLines={actorName ? 1 : 2}
      subtitle={actorName ? title : body || undefined}
      subtitleLines={2}
      meta={item.timeLabel}
      unread={!item.isRead}
      onPress={onPress}
      onLongPress={() => onLongPress(shown)}
      accessibilityLabel={[item.isRead ? null : "Unread", actorName, title, body, item.timeLabel]
        .filter(Boolean)
        .join(", ")}
      accessibilityHint="Hold for more actions"
    >
      {actorName && body ? (
        <AppText variant="subhead" tone="secondary" numberOfLines={2}>
          {body}
        </AppText>
      ) : null}
      {onRespond ? (
        <View style={styles.answers}>
          {RSVP_OPTIONS.map((option) => (
            <Button
              key={option.status}
              size="small"
              kind="secondary"
              label={option.label}
              disabled={respondBusy}
              onPress={() => onRespond(option.proto)}
            />
          ))}
        </View>
      ) : null}
    </ListRow>
  );
}

/** Who did it, with the kind of event as a small badge. */
function NotificationMark({ item }: { item: SerializedNotification }) {
  const T = useTheme();
  const Icon = ICONS[item.iconKind];
  const hue = item.tone === "danger" ? T.red : item.tone === "warning" ? T.yellow : null;
  if (!item.actorName) return <IconTile icon={Icon} color={hue ?? undefined} />;
  return (
    <View>
      <Avatar name={item.actorName} avatarUrl={item.actorAvatarUrl ?? undefined} size={MARK} />
      <View
        style={[
          styles.badge,
          { backgroundColor: hue ? softFill(hue, T) : T.surfaceHigh, borderColor: T.pageBg },
        ]}
      >
        <Icon size={12} color={hue ?? T.text} weight="fill" />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  badge: {
    position: "absolute",
    right: -6,
    bottom: -4,
    width: BADGE,
    height: BADGE,
    borderRadius: BADGE / 2,
    borderWidth: 2,
    alignItems: "center",
    justifyContent: "center",
  },
  answers: { flexDirection: "row", flexWrap: "wrap", gap: SPACE.sm, paddingVertical: SPACE.sm },
});
