import { ContentType } from "@uniffy/proto/common/v1/common_pb";
import type { UrnType } from "@shared/lib/contentTypes";

interface LibraryTypeConfig {
  label: string;
  labelPlural: string;
  contentType: ContentType;
}

export const LIBRARY_TYPES: Record<UrnType, LibraryTypeConfig> = {
  CALL: { label: "Call", labelPlural: "Calls", contentType: ContentType.CALL },
  NOTE: { label: "Note", labelPlural: "Notes", contentType: ContentType.NOTE },
  TAG: { label: "Tag", labelPlural: "Tags", contentType: ContentType.TAG },
  FOLDER: {
    label: "Folder",
    labelPlural: "Folders",
    contentType: ContentType.FOLDER,
  },
  FILE: { label: "File", labelPlural: "Files", contentType: ContentType.FILE },
  PROJECT: {
    label: "Project",
    labelPlural: "Projects",
    contentType: ContentType.PROJECT,
  },
  TASK: { label: "Task", labelPlural: "Tasks", contentType: ContentType.TASK },
  CALENDAR: {
    label: "Calendar",
    labelPlural: "Calendars",
    contentType: ContentType.CALENDAR,
  },
  CALENDAR_EVENT: {
    label: "Event",
    labelPlural: "Events",
    contentType: ContentType.CALENDAR_EVENT,
  },
  ROOM: { label: "Room", labelPlural: "Rooms", contentType: ContentType.ROOM },
  CHAT: { label: "Chat", labelPlural: "Chats", contentType: ContentType.CHAT },
  CHAT_MESSAGE: {
    label: "Message",
    labelPlural: "Messages",
    contentType: ContentType.CHAT_MESSAGE,
  },
  AGENT_FOLDER: {
    label: "Agent folder",
    labelPlural: "Agent folders",
    contentType: ContentType.AGENT_FOLDER,
  },
  AGENT_CHAT: {
    label: "Agent chat",
    labelPlural: "Agent chats",
    contentType: ContentType.AGENT_CHAT,
  },
  AGENT_CRON_TASK: {
    label: "Automation",
    labelPlural: "Automations",
    contentType: ContentType.AGENT_CRON_TASK,
  },
  AGENT: { label: "Agent", labelPlural: "Agents", contentType: ContentType.AGENT },
  TEAM: { label: "Team", labelPlural: "Teams", contentType: ContentType.TEAM },
  USER: { label: "Person", labelPlural: "People", contentType: ContentType.USER },
};

/** What bookmarks can be narrowed to, the same types the web offers. */
export const BOOKMARK_FILTER_TYPES: UrnType[] = [
  "NOTE",
  "FILE",
  "FOLDER",
  "CHAT_MESSAGE",
  "CALENDAR",
  "CALENDAR_EVENT",
  "PROJECT",
  "TASK",
  "CHAT",
  "AGENT",
  "ROOM",
];

/** The content types that can carry a tag. */
export const TAG_FILTER_TYPES: UrnType[] = [
  "NOTE",
  "FILE",
  "CALENDAR",
  "CALENDAR_EVENT",
  "CHAT",
  "AGENT",
  "PROJECT",
  "TASK",
];

export function toContentTypes(types: UrnType[]): ContentType[] {
  return types.map((type) => LIBRARY_TYPES[type].contentType);
}
