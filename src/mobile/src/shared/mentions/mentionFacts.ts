import { SearchResultType } from "@uniffy/proto/search/v1/search_pb";
import { getEffectiveTimeZone } from "@core/datetimePrefs";
import { contentTypeLabel, idFromUrn, nativeRouteFor, urnTypeOf } from "@shared/lib/contentTypes";
import type { UrnType } from "@shared/lib/contentTypes";
import { formatDateShort } from "@shared/lib/dateFormatting";
import { fileExtension } from "@shared/lib/fileExtension";
import { amenityLine } from "@shared/lib/roomFacts";
import { zonedDayKey } from "@shared/lib/zonedTime";
import type { MentionState } from "@shared/mentions/mentionState";

export const NO_ACCESS = "You have no access";
export const NO_ANSWER = "It could not be looked up";

/** The text of a message is its name, and a sentence has no room for all of it. */
const MESSAGE_NAME_LENGTH = 60;

export const typeWord = (type: UrnType | null) =>
  type ? contentTypeLabel(SearchResultType[type]) : "Item";

export const counted = (count: number, one: string, many = `${one}s`) =>
  `${count} ${count === 1 ? one : many}`;

export const listed = (...parts: (string | undefined | false)[]) =>
  parts.filter(Boolean).join(", ");

/** What takes the place of a name nobody should read any more. */
export function deletedName(urn: string): string {
  return `Deleted ${typeWord(urnTypeOf(urn)).toLowerCase()}`;
}

/** What takes the place of a name where only those with access may read it. */
export function privateName(urn: string): string {
  return `Private ${typeWord(urnTypeOf(urn)).toLowerCase()}`;
}

/** The name of a reference now. `label` is the one the text was stored with. */
export function mentionName(urn: string, label: string, state: MentionState | undefined): string {
  if (state?.availability === "deleted") return deletedName(urn);
  const title = state?.availability === "available" && state.title?.replace(/\s+/g, " ").trim();
  if (!title) return label;
  switch (urnTypeOf(urn)) {
    case "TASK":
      return state.projectSlug && state.taskNumber
        ? `${state.projectSlug.toUpperCase()}-${state.taskNumber} ${title}`
        : title;
    case "CHAT_MESSAGE":
      return title.length > MESSAGE_NAME_LENGTH
        ? `${title.slice(0, MESSAGE_NAME_LENGTH).trimEnd()}...`
        : title;
    default:
      return title;
  }
}

/** Finished or called off, so the name is struck out. */
export function isMentionOver(urn: string, state: MentionState | undefined): boolean {
  if (state?.availability !== "available") return false;
  const type = urnTypeOf(urn);
  if (type === "TASK") return /done|complete|closed/i.test(state.status ?? "");
  return type === "CALENDAR_EVENT" && state.eventStatus === "CANCELLED";
}

/** Start and end of an event or a call. A call that goes on has no end. */
export function spanOf(urn: string, state: MentionState): { start: number; end: number } | null {
  const isCall = urnTypeOf(urn) === "CALL";
  const start = Date.parse((isCall ? state.callStartedAt : state.startTime) ?? "");
  if (Number.isNaN(start)) return null;
  const end = Date.parse((isCall ? state.callEndedAt : state.endTime) ?? "");
  return { start, end: Number.isNaN(end) ? (isCall ? Infinity : start) : end };
}

export function isLive(urn: string, state: MentionState, now: number): boolean {
  if (state.isAllDay || isMentionOver(urn, state)) return false;
  const span = spanOf(urn, state);
  return !!span && span.start <= now && now < span.end;
}

/** The next moment at which the facts of an event change by themselves. */
export function nextMentionChange(
  urn: string,
  state: MentionState | undefined,
  now: number,
): number | null {
  if (state?.availability !== "available" || state.isAllDay) return null;
  const type = urnTypeOf(urn);
  const span = type === "CALENDAR_EVENT" || type === "CALL" ? spanOf(urn, state) : null;
  if (!span) return null;
  const next = [span.start, span.end].find((moment) => moment > now);
  return next === undefined || next === Infinity ? null : next;
}

/** An all-day event keeps its date for every reader, so its own zone names the day. */
export function dayKeyOf(state: MentionState, instant: number): string {
  const day = (zone?: string) => zonedDayKey(new Date(instant), zone);
  try {
    return day(state.isAllDay ? state.timeZone : undefined);
  } catch {
    return day();
  }
}

export const dayOf = (state: MentionState, instant: number) =>
  formatDateShort(dayKeyOf(state, instant));

export function clock(instant: number): string {
  return new Date(instant).toLocaleTimeString(undefined, {
    hour: "numeric",
    minute: "2-digit",
    timeZone: getEffectiveTimeZone(),
  });
}

const TYPE_OF_MIME: [RegExp, string][] = [
  [/^image\//, "Image"],
  [/^video\//, "Video"],
  [/^audio\//, "Audio"],
  [/pdf$/, "PDF"],
  [/csv$/, "CSV"],
  [/spreadsheet|excel/, "Spreadsheet"],
  [/presentation|powerpoint/, "Slides"],
  [/wordprocessing|msword/, "Document"],
  [/zip|compressed/, "Archive"],
  [/tar$/, "Archive"],
  [/^text\//, "Text"],
];

export function fileType(state: MentionState): string | undefined {
  return TYPE_OF_MIME.find(([mime]) => mime.test(state.mimeType ?? ""))?.[1];
}

/** One short fact behind the name in a sentence. */
export function mentionFact(
  urn: string,
  state: MentionState | undefined,
  now: number,
): string | undefined {
  if (state?.availability !== "available") return undefined;
  switch (urnTypeOf(urn)) {
    case "TASK":
      return state.statusLabel;
    case "FILE":
      return fileExtension(state.title ?? "") ? undefined : fileType(state);
    case "PROJECT":
      return state.totalTasks
        ? `${Math.round((100 * (state.completedTasks ?? 0)) / state.totalTasks)}%`
        : undefined;
    case "CALENDAR_EVENT":
    case "CALL": {
      if (isMentionOver(urn, state)) return "Cancelled";
      if (isLive(urn, state, now)) return "Live";
      const span = spanOf(urn, state);
      return span ? dayOf(state, span.start) : undefined;
    }
    case "FOLDER": {
      if (state.fileCount === undefined && state.folderCount === undefined) return undefined;
      return itemCount((state.fileCount ?? 0) + (state.folderCount ?? 0));
    }
    case "NOTE":
      return state.nodeType === "FOLDER" ? itemCount(state.childCount ?? 0) : undefined;
    case "CHAT_MESSAGE":
      return state.senderName;
    default:
      return undefined;
  }
}

const itemCount = (count: number) => (count === 0 ? "Empty" : counted(count, "item"));

const CHANNEL_KIND: Record<string, string> = {
  PUBLIC: "Public channel",
  PRIVATE: "Private channel",
  DIRECT: "Direct message",
  GROUP_DM: "Group message",
};

/** "Thu, Nov 12, 10:00 AM to 11:00 AM". */
function when(urn: string, state: MentionState): string | undefined {
  const span = spanOf(urn, state);
  if (!span) return undefined;
  const first = dayOf(state, span.start);
  // An end on midnight belongs to the day before.
  const last = Number.isFinite(span.end) ? dayOf(state, Math.max(span.start, span.end - 1)) : first;
  if (state.isAllDay) return first === last ? first : `${first} to ${last}`;
  const from = clock(span.start);
  if (!Number.isFinite(span.end) || span.end === span.start) return listed(first, from);
  const to = last === first ? clock(span.end) : `${dayOf(state, span.end)}, ${clock(span.end)}`;
  return `${listed(first, from)} to ${to}`;
}

/** What the sheet of a reference says below its name, one line each. */
export function mentionDetails(
  urn: string,
  state: MentionState | undefined,
  now: number,
): string[] {
  const type = urnTypeOf(urn);
  const word = typeWord(type);
  switch (state?.availability) {
    case undefined:
      return [word];
    case "deleted":
      return ["It is no longer there"];
    case "unavailable":
      return [word, NO_ANSWER];
    case "restricted":
      return [word, requestLine(state)];
    case "available":
      return factLines(urn, type, word, state, now).filter((line) => line !== "");
  }
}

function requestLine({ request }: MentionState): string {
  if (request?.state === "pending") return "You asked for access";
  if (request?.state !== "denied") return NO_ACCESS;
  return request.askAgainAt
    ? `Your request was denied. You can ask again on ${formatDateShort(new Date(request.askAgainAt * 1000).toISOString())}`
    : "Your request was denied";
}

/** What a reader who has no access can do. `asks` is false while the answer stands. */
export function accessStep(
  { request }: MentionState,
  now: number,
): { label: string; asks: boolean } {
  if (request?.state === "pending") return { label: "Access requested", asks: false };
  const denied = request?.state === "denied" && (request.askAgainAt ?? 0) * 1000 > now;
  return denied
    ? { label: "Request denied", asks: false }
    : { label: "Request access", asks: true };
}

/** Where a room is. The place people typed often names floor and building already. */
function roomPlace({ floor, building, location }: MentionState): string {
  return location && building && location.includes(building)
    ? location
    : listed(floor && `Floor ${floor}`, building, location);
}

function factLines(
  urn: string,
  type: UrnType | null,
  word: string,
  state: MentionState,
  now: number,
): string[] {
  const live = isLive(urn, state, now) ? "Live now" : undefined;
  switch (type) {
    case "TASK":
      return [
        listed(word, state.statusLabel, state.priorityLabel && `${state.priorityLabel} priority`),
        listed(state.dueDate && `Due ${formatDateShort(state.dueDate)}`, state.assigneeName),
        state.projectName ?? "",
      ];
    case "NOTE":
      return state.nodeType === "FOLDER"
        ? [listed("Folder", counted(state.childCount ?? 0, "note")), state.parentLabel ?? ""]
        : [listed(word, state.parentLabel)];
    case "FILE":
      return [listed(word, fileType(state)), state.parentLabel ?? ""];
    case "FOLDER":
      return [
        listed(
          word,
          state.fileCount !== undefined && counted(state.fileCount, "file"),
          !!state.folderCount && counted(state.folderCount, "folder"),
        ),
        state.parentLabel ?? "",
      ];
    case "PROJECT":
      return [
        listed(
          word,
          !!state.totalTasks && `${state.completedTasks ?? 0} of ${state.totalTasks} tasks done`,
        ),
      ];
    case "CALENDAR_EVENT":
      return [
        listed(isMentionOver(urn, state) ? "Cancelled event" : word, live),
        when(urn, state) ?? "",
        state.location ?? "",
      ];
    case "CALL":
      return [listed(word, live), when(urn, state) ?? ""];
    case "CHAT":
      return [
        listed(
          CHANNEL_KIND[state.channelType ?? ""] ?? word,
          !!state.memberCount && counted(state.memberCount, "person", "people"),
        ),
        state.parentLabel ?? "",
      ];
    case "CHAT_MESSAGE":
      return [
        [word, state.senderName && `from ${state.senderName}`].filter(Boolean).join(" "),
        state.parentLabel ?? "",
      ];
    case "ROOM":
      return [
        listed(word, !!state.capacity && counted(state.capacity, "seat")),
        roomPlace(state),
        amenityLine((state.amenities ?? "").split(", ").filter(Boolean)),
      ];
    case "TAG":
      return [
        listed(word, state.usageCount !== undefined && `on ${counted(state.usageCount, "item")}`),
      ];
    case "TEAM":
      return [
        listed(word, !!state.memberCount && counted(state.memberCount, "person", "people")),
        state.parentLabel ? `Part of ${state.parentLabel}` : "",
      ];
    case "USER":
      return [listed(state.jobTitle, state.department) || word, state.email ?? ""];
    default:
      return [listed(word, state.parentLabel)];
  }
}

/** The screen of a reference. Null for what has none, and for what the reader cannot open. */
export function mentionRoute(urn: string, state: MentionState | undefined): string | null {
  const type = urnTypeOf(urn);
  if (!type || (state && state.availability !== "available")) return null;
  const metadata: Record<string, string> = {};
  if (state?.nodeType) metadata["node_type"] = state.nodeType;
  if (state?.channelId) metadata["channel_id"] = state.channelId;
  return nativeRouteFor(SearchResultType[type], idFromUrn(urn), metadata);
}
