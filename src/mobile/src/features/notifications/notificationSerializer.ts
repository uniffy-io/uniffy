import { JOIN_CALL_PARAM, JOIN_CALL_VALUE } from "@features/chat/useJoinCallParam";
import { formatCompactAge } from "@shared/lib/dateFormatting";
import { timestampSeconds } from "@shared/lib/timestamps";
import { deletedName, mentionName } from "@shared/mentions/mentionFacts";
import type { MentionState } from "@shared/mentions/mentionState";
import { mentionsAsWords } from "@shared/mentions/mentionText";
import type { Notification as ProtoNotification } from "@uniffy/proto/notifications/v1/notifications_pb";
import { NotificationType } from "@uniffy/proto/notifications/v1/notifications_pb";

export type NotificationIconKind =
  | "share"
  | "mention"
  | "edit"
  | "calendar"
  | "task"
  | "chat"
  | "comment"
  | "permission"
  | "system";

export interface SerializedNotification {
  id: string;
  title: string;
  body: string;
  actorName: string;
  actorAvatarUrl: string | null;
  isRead: boolean;
  createdAtSeconds: number;
  timeLabel: string;
  sourceUrn: string;
  route: string | null;
  iconKind: NotificationIconKind;
  tone: "danger" | "warning" | null;
  notificationType: number;
  /** For a calendar invite: the event to answer, so the row can RSVP inline. */
  eventId: string | null;
}

type TypeMeta = { kind: NotificationIconKind; tone?: "danger" | "warning" };

const TYPE_META: Record<number, TypeMeta> = {
  [NotificationType.CONTENT_SHARED]: { kind: "share" },
  [NotificationType.CONTENT_MENTIONED]: { kind: "mention" },
  [NotificationType.CONTENT_EDITED]: { kind: "edit" },
  [NotificationType.CALENDAR_REMINDER]: { kind: "calendar" },
  [NotificationType.CALENDAR_INVITE]: { kind: "calendar" },
  [NotificationType.CALENDAR_RESPONSE]: { kind: "calendar" },
  [NotificationType.CALENDAR_CANCELLED]: { kind: "calendar", tone: "danger" },
  [NotificationType.CALENDAR_SUBSCRIPTION_FAILED]: { kind: "calendar", tone: "warning" },
  [NotificationType.CALENDAR_CONNECTION_NEEDS_RECONNECT]: { kind: "calendar", tone: "warning" },
  [NotificationType.CALENDAR_SYNC_CONFLICT]: { kind: "calendar", tone: "warning" },
  [NotificationType.PERMISSION_GRANTED]: { kind: "permission" },
  [NotificationType.PERMISSION_REVOKED]: { kind: "permission", tone: "danger" },
  [NotificationType.SYSTEM_ANNOUNCEMENT]: { kind: "system", tone: "warning" },
  [NotificationType.TASK_ASSIGNED]: { kind: "task" },
  [NotificationType.TASK_DUE_SOON]: { kind: "task", tone: "warning" },
  [NotificationType.TASK_OVERDUE]: { kind: "task", tone: "danger" },
  [NotificationType.TIMER_LIMIT_REACHED]: { kind: "task", tone: "warning" },
  [NotificationType.TIMESHEET_SUBMITTED]: { kind: "task" },
  [NotificationType.TIMESHEET_APPROVED]: { kind: "task" },
  [NotificationType.TIMESHEET_REJECTED]: { kind: "task", tone: "danger" },
  [NotificationType.TIMESHEET_REMINDER]: { kind: "task", tone: "warning" },
  [NotificationType.CHAT_MENTION]: { kind: "chat" },
  [NotificationType.CHAT_DM]: { kind: "chat" },
  [NotificationType.CHAT_CHANNEL_INVITE]: { kind: "chat" },
  [NotificationType.CHAT_CHANNEL_REMOVED]: { kind: "chat", tone: "danger" },
  [NotificationType.CHAT_THREAD_REPLY]: { kind: "chat" },
  [NotificationType.COMMENT_ADDED]: { kind: "comment" },
  [NotificationType.COMMENT_REPLY]: { kind: "comment" },
  [NotificationType.COMMENT_MENTIONED]: { kind: "comment" },
  [NotificationType.COMMENT_RESOLVED]: { kind: "comment" },
  [NotificationType.ACCESS_REQUESTED]: { kind: "permission" },
  [NotificationType.ACCESS_REQUEST_DENIED]: { kind: "permission", tone: "danger" },
};

const CONTENT_TYPE_ROUTE: Record<string, (id: string) => string> = {
  CALENDAR: (id) => `/calendar?calendar=${id}`,
  NOTE: (id) => `/notes/${id}`,
  FILE: (id) => `/files/${id}`,
  CHAT: (id) => `/chat/${id}`,
  CALENDAR_EVENT: (id) => `/calendar/${id}`,
  PROJECT: (id) => `/projects/${id}`,
  TASK: (id) => `/projects/task/${id}`,
};

/** Build a mobile route from a content URN (`urn:uniffy:content:TYPE:id`). */
export function routeFromUrn(urn: string): string | null {
  if (!urn) return null;
  const parts = urn.split(":");
  const type = parts[3];
  const id = parts[parts.length - 1];
  const builder = type ? CONTENT_TYPE_ROUTE[type] : undefined;
  return builder && id ? builder(id) : null;
}

// Chat notifications carry the CHAT channel URN as their source; the message that
// triggered them only exists in metadata.
function routeForNotification(proto: ProtoNotification): string | null {
  if (proto.notificationType === NotificationType.CHAT_THREAD_REPLY) {
    const rootMessageId = proto.metadata.root_message_id;
    const channelId = proto.metadata.channel_id;
    if (rootMessageId && channelId) {
      return `/chat/thread/${rootMessageId}?channelId=${channelId}`;
    }
  }
  // A reminder for an event bound to a channel opens that channel ready to join,
  // rather than the event page the URN points at. Reminders for unbound events
  // keep the ordinary route.
  if (proto.notificationType === NotificationType.CALENDAR_REMINDER) {
    const channelId = proto.metadata.channel_id;
    if (channelId) {
      return `/chat/${channelId}?${JOIN_CALL_PARAM}=${JOIN_CALL_VALUE}`;
    }
  }
  // The account behind it is reconnected on the web; the calendar list is where
  // mobile shows which calendars stopped syncing.
  if (proto.notificationType === NotificationType.CALENDAR_CONNECTION_NEEDS_RECONNECT) {
    return "/calendar";
  }
  return routeFromUrn(proto.sourceUrn);
}

/** Event id an invite points at, so the row can answer without opening it. */
function inviteEventId(proto: ProtoNotification): string | null {
  if (proto.notificationType !== NotificationType.CALENDAR_INVITE) return null;
  const parts = proto.sourceUrn.split(":");
  if (parts[3] !== "CALENDAR_EVENT") return null;
  return parts[parts.length - 1] || null;
}

export function notificationToPlain(proto: ProtoNotification): SerializedNotification {
  const meta = TYPE_META[proto.notificationType] ?? {
    kind: "system" as const,
  };
  const createdAtSeconds = timestampSeconds(proto.createdAt);
  return {
    id: proto.id,
    // The server writes it as the end of a sentence that begins with the person.
    title:
      meta.kind === "comment"
        ? proto.title.charAt(0).toUpperCase() + proto.title.slice(1)
        : proto.title,
    body: proto.body,
    actorName: proto.actorName || "",
    actorAvatarUrl: proto.actorAvatarUrl || null,
    isRead: proto.isRead,
    createdAtSeconds,
    timeLabel: formatCompactAge(createdAtSeconds),
    sourceUrn: proto.sourceUrn,
    route: routeForNotification(proto),
    iconKind: meta.kind,
    tone: meta.tone ?? null,
    notificationType: proto.notificationType,
    eventId: inviteEventId(proto),
  };
}

// "Mentioned you in: Plan", where the last part is the name the item had then.
const NAMED_TITLE = /^([^:]+): .+$/s;

/**
 * The words of a notification with the names of now. Nothing tells the name or the text of an item
 * that was deleted, except the notice that an event is cancelled, which says nothing without it.
 */
export function liveNotification(
  item: SerializedNotification,
  source: MentionState | undefined,
  liveNames: (text: string) => string,
): SerializedNotification {
  const words = {
    title: mentionsAsWords(liveNames(item.title)),
    body: mentionsAsWords(liveNames(item.body)),
  };
  const [, what] = NAMED_TITLE.exec(words.title) ?? [];
  if (item.notificationType === NotificationType.CALENDAR_CANCELLED) return { ...item, ...words };
  if (source?.availability === "deleted") {
    return {
      ...item,
      title: what ? `${what}: ${deletedName(item.sourceUrn)}` : words.title,
      body: "",
    };
  }
  if (what && source?.availability === "available") {
    words.title = `${what}: ${mentionName(item.sourceUrn, "", source)}`;
  }
  return { ...item, ...words };
}
