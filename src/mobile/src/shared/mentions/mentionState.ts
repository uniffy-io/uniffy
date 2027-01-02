import { UrnAvailability } from "@uniffy/proto/search/v1/search_pb";
import type { UrnMetadata } from "@uniffy/proto/search/v1/search_pb";
import { AccessRequestState } from "@uniffy/proto/permissions/v1/permissions_pb";

export type MentionAvailability = "available" | "restricted" | "deleted" | "unavailable";

export type AccessRequest = {
  state: "pending" | "approved" | "denied" | "canceled";
  /** When a denied request can be repeated, in seconds. */
  askAgainAt?: number;
};

type MentionFields = {
  title?: string;
  /** The first words of the item. */
  description?: string;
  /** The folder, category or team around the item. */
  parentLabel?: string;
  status?: string;
  statusLabel?: string;
  statusColor?: string;
  timeZone?: string;

  taskNumber?: number;
  projectSlug?: string;
  projectName?: string;
  priorityLabel?: string;
  dueDate?: string;
  /** The first of `assigneeIds`. */
  assigneeName?: string;
  assigneeIds?: string[];
  completedSubtasks?: number;
  totalSubtasks?: number;
  blockedByCount?: number;

  completedTasks?: number;
  totalTasks?: number;

  startTime?: string;
  endTime?: string;
  isAllDay?: boolean;
  eventStatus?: string;
  location?: string;
  meetingUrl?: string;

  mimeType?: string;
  fileSize?: number;
  fileVersion?: number;

  /** `FOLDER` for a folder of notes. */
  nodeType?: string;
  childCount?: number;
  fileCount?: number;
  folderCount?: number;

  capacity?: number;
  building?: string;
  floor?: string;
  amenities?: string;

  channelType?: string;
  /** Where a message stands, and where the call of an event takes place. */
  channelId?: string;
  memberCount?: number;
  senderName?: string;

  callStartedAt?: string;
  callEndedAt?: string;

  usageCount?: number;

  avatarUrl?: string;
  emoji?: string;
  email?: string;
  jobTitle?: string;
  department?: string;
};

/** What the server says about one reference. */
export type MentionState = MentionFields & {
  availability: MentionAvailability;
  canRequestAccess?: boolean;
  request?: AccessRequest;
  /** For one day of a series: the event that stands for that day when it was edited. */
  dayEventId?: string;
};

const text = (value: string) => value || undefined;
const count = (value: string) => {
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) ? parsed : undefined;
};

/** An empty value means that the item has none any more, so every reader returns its key. */
const FIELDS: Record<string, (value: string) => MentionFields> = {
  title: (v) => ({ title: text(v) }),
  description: (v) => ({ description: text(v) }),
  parent_label: (v) => ({ parentLabel: text(v) }),
  status: (v) => ({ status: text(v) }),
  status_label: (v) => ({ statusLabel: text(v) }),
  status_color: (v) => ({ statusColor: text(v) }),
  timezone: (v) => ({ timeZone: text(v) }),
  task_number: (v) => ({ taskNumber: count(v) }),
  project_slug: (v) => ({ projectSlug: text(v) }),
  project_name: (v) => ({ projectName: text(v) }),
  priority_label: (v) => ({ priorityLabel: text(v) }),
  due_date: (v) => ({ dueDate: text(v) }),
  assignee_name: (v) => ({ assigneeName: text(v) }),
  assignee_ids: (v) => ({ assigneeIds: v ? v.split(",") : undefined }),
  subtask_completed: (v) => ({ completedSubtasks: count(v) }),
  subtask_total: (v) => ({ totalSubtasks: count(v) }),
  blocked_by_count: (v) => ({ blockedByCount: count(v) }),
  completed_tasks: (v) => ({ completedTasks: count(v) }),
  total_tasks: (v) => ({ totalTasks: count(v) }),
  start_time: (v) => ({ startTime: text(v) }),
  end_time: (v) => ({ endTime: text(v) }),
  is_all_day: (v) => ({ isAllDay: v === "true" }),
  event_status: (v) => ({ eventStatus: text(v) }),
  location: (v) => ({ location: text(v) }),
  meeting_url: (v) => ({ meetingUrl: text(v) }),
  mime_type: (v) => ({ mimeType: text(v) }),
  file_size: (v) => ({ fileSize: count(v) }),
  file_version: (v) => ({ fileVersion: count(v) }),
  node_type: (v) => ({ nodeType: text(v) }),
  child_count: (v) => ({ childCount: count(v) }),
  file_count: (v) => ({ fileCount: count(v) }),
  folder_count: (v) => ({ folderCount: count(v) }),
  capacity: (v) => ({ capacity: count(v) }),
  building: (v) => ({ building: text(v) }),
  floor: (v) => ({ floor: text(v) }),
  amenities: (v) => ({ amenities: text(v) }),
  channel_type: (v) => ({ channelType: text(v) }),
  channel_id: (v) => ({ channelId: text(v) }),
  member_count: (v) => ({ memberCount: count(v) }),
  sender_name: (v) => ({ senderName: text(v) }),
  started_at: (v) => ({ callStartedAt: text(v) }),
  ended_at: (v) => ({ callEndedAt: text(v) }),
  usage_count: (v) => ({ usageCount: count(v) }),
  user_avatar_url: (v) => ({ avatarUrl: text(v) }),
  agent_emoji: (v) => ({ emoji: text(v) }),
  user_email: (v) => ({ email: text(v) }),
  job_title: (v) => ({ jobTitle: text(v) }),
  department: (v) => ({ department: text(v) }),
};

/**
 * Reads the snake_case facts of the server. A resolved reference and an event of the stream name
 * them alike, so both go through here and a new fact needs one line.
 */
export function mentionFields(changes: Readonly<Record<string, string>>): MentionFields {
  const fields: MentionFields = {};
  for (const [key, value] of Object.entries(changes)) {
    Object.assign(fields, FIELDS[key]?.(value ?? ""));
  }
  return fields;
}

function availabilityOf(meta: UrnMetadata): MentionAvailability {
  switch (meta.availability) {
    case UrnAvailability.AVAILABLE:
      return "available";
    case UrnAvailability.RESTRICTED:
      return "restricted";
    case UrnAvailability.DELETED:
      return "deleted";
    default:
      return "unavailable";
  }
}

/** The web address of an event names the event that is open there. */
function eventOf(url: string): string | undefined {
  return /[?&]event=([^&#]+)/.exec(url)?.[1];
}

/** Only an available item has facts. Whatever else the server sends about another one is left out. */
export function resolvedMention(meta: UrnMetadata): MentionState {
  const availability = availabilityOf(meta);
  if (availability === "restricted") {
    return { availability, canRequestAccess: meta.canRequestAccess };
  }
  if (availability !== "available") return { availability };
  return {
    availability,
    ...mentionFields(meta.metadata),
    title: meta.title || undefined,
    description: meta.description || undefined,
    dayEventId: eventOf(meta.url),
  };
}

const REQUEST_STATES: Partial<Record<AccessRequestState, AccessRequest["state"]>> = {
  [AccessRequestState.PENDING]: "pending",
  [AccessRequestState.APPROVED]: "approved",
  [AccessRequestState.DENIED]: "denied",
  [AccessRequestState.CANCELED]: "canceled",
};

export function accessRequest(
  state: AccessRequestState,
  askAgainAt?: { seconds: bigint },
): AccessRequest | undefined {
  const known = REQUEST_STATES[state];
  if (!known) return undefined;
  return askAgainAt ? { state: known, askAgainAt: Number(askAgainAt.seconds) } : { state: known };
}
