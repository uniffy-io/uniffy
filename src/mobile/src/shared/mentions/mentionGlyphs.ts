import type { UrnType } from "@shared/lib/contentTypes";

/** Letters of the font in `assets/fonts/ContentIcons.ttf`, made by `scripts/content-icons-font.py`. */
export const MENTION_GLYPHS = {
  note: "\ue000",
  file: "\ue001",
  folder: "\ue002",
  task: "\ue003",
  project: "\ue004",
  event: "\ue005",
  chat: "\ue006",
  message: "\ue007",
  call: "\ue008",
  room: "\ue009",
  tag: "\ue00a",
  agent: "\ue00b",
  timer: "\ue00c",
  link: "\ue00d",
  lock: "\ue00e",
  trash: "\ue00f",
} as const;

export type MentionGlyph = keyof typeof MENTION_GLYPHS;

/** The same icons as `CONTENT_ICONS`. People stand in a sentence as `@Name`, without one. */
export const GLYPH_OF_TYPE: Record<Exclude<UrnType, "USER" | "TEAM" | "AGENT">, MentionGlyph> = {
  AGENT_CHAT: "agent",
  AGENT_CRON_TASK: "timer",
  AGENT_FOLDER: "folder",
  CALENDAR: "event",
  CALENDAR_EVENT: "event",
  CALL: "call",
  CHAT: "chat",
  CHAT_MESSAGE: "message",
  FILE: "file",
  FOLDER: "folder",
  NOTE: "note",
  PROJECT: "project",
  ROOM: "room",
  TAG: "tag",
  TASK: "task",
};
