import { urnTypeOf } from "@shared/lib/contentTypes";
import type { UrnType } from "@shared/lib/contentTypes";
import { formatDateShort, parseCalendarDate } from "@shared/lib/dateFormatting";
import { fileExtension } from "@shared/lib/fileExtension";
import { zonedDayKey } from "@shared/lib/zonedTime";
import { formatSize } from "@shared/media/serializedFile";
import {
  clock,
  counted,
  dayKeyOf,
  dayOf,
  deletedName,
  fileType,
  isLive,
  isMentionOver,
  listed,
  mentionDetails,
  mentionName,
  NO_ACCESS,
  NO_ANSWER,
  spanOf,
  typeWord,
} from "@shared/mentions/mentionFacts";
import type { MentionState } from "@shared/mentions/mentionState";

/** One line of a card. */
export type CardFact = {
  text: string;
  /** Words in front that stand out, in a tone of the app or in a color people picked. */
  lead?: { text: string; tone?: "accent" | "danger"; color?: string };
  /** A bar in place of words. */
  percent?: number;
};

// People, agents and teams are always text, as on the web.
const LINES: Partial<Record<UrnType, number>> = {
  CALENDAR_EVENT: 3,
  CALL: 2,
  CHAT: 2,
  CHAT_MESSAGE: 2,
  FILE: 2,
  FOLDER: 2,
  NOTE: 2,
  PROJECT: 2,
  ROOM: 3,
  TAG: 2,
  TASK: 3,
};

export function hasCard(urn: string): boolean {
  const type = urnTypeOf(urn);
  return type !== null && type in LINES;
}

/** Lines of facts a card keeps free, so it is as high before the server has answered as after. */
export function cardLines(urn: string): number {
  return LINES[urnTypeOf(urn) ?? "NOTE"] ?? 2;
}

const PICTURED = new Set(
  ".jpg .jpeg .png .gif .webp .bmp .tif .tiff .pdf .mp4 .webm .mov .avi .mkv .mpeg .mpg .ogv".split(
    " ",
  ),
);

/** Whether a file shows its picture on top. The stored name tells it before the server does. */
export function hasCover(urn: string, label: string): boolean {
  return urnTypeOf(urn) === "FILE" && PICTURED.has(fileExtension(label.trim()).toLowerCase());
}

/** Two lines hold more of a message than its name does. */
export function cardTitle(urn: string, label: string, state: MentionState | undefined): string {
  if (state?.availability === "deleted") return deletedName(urn);
  const message = urnTypeOf(urn) === "CHAT_MESSAGE" && (state?.description || state?.title);
  return message ? message.replace(/\s+/g, " ").trim() : mentionName(urn, label, state);
}

/** "Thu, Nov 12". */
function weekdayOf(state: MentionState, instant: number): string {
  const weekday = parseCalendarDate(dayKeyOf(state, instant)).toLocaleDateString(undefined, {
    weekday: "short",
  });
  return listed(weekday, dayOf(state, instant));
}

/** "10:00 to 11:00 AM", with the half of the day once where both ends share it. */
function hours(start: number, end: number): string {
  const [from, to] = [clock(start), clock(end)];
  const half = /\s?\D+$/.exec(from)?.[0];
  return `${half && to.endsWith(half) ? from.slice(0, -half.length) : from} to ${to}`;
}

/** A line for the day and one for the time, since a small phone has no room for both in one. */
function times(urn: string, state: MentionState): string[] {
  const span = spanOf(urn, state);
  if (!span) return [];
  const first = weekdayOf(state, span.start);
  if (!Number.isFinite(span.end)) return [first, `Since ${clock(span.start)}`];
  // An end on midnight belongs to the day before.
  const last = weekdayOf(state, Math.max(span.start, span.end - 1));
  if (state.isAllDay) return [first === last ? first : `${first} to ${last}`, "All day"];
  if (first === last) {
    return [first, span.end === span.start ? clock(span.start) : hours(span.start, span.end)];
  }
  return [
    listed(first, clock(span.start)),
    `to ${listed(weekdayOf(state, span.end), clock(span.end))}`,
  ];
}

function timeFacts(urn: string, state: MentionState, now: number): CardFact[] {
  const [day = "", time = ""] = times(urn, state);
  const live = isLive(urn, state, now);
  if (live || isMentionOver(urn, state)) {
    const start = spanOf(urn, state)?.start ?? now;
    // What goes on needs no day, unless it began on another one.
    const rest = live && dayKeyOf(state, start) === dayKeyOf(state, now) ? "" : day;
    const lead: CardFact["lead"] = live
      ? { text: "Live now", tone: "accent" }
      : { text: "Cancelled", tone: "danger" };
    return [{ lead, text: rest && `, ${rest}` }, { text: time }];
  }
  const word = state.eventStatus === "TENTATIVE" ? "Tentative event" : typeWord(urnTypeOf(urn));
  return [{ text: listed(word, day) }, { text: time }];
}

function taskFacts(urn: string, state: MentionState, now: number): CardFact[] {
  const { statusLabel, priorityLabel, dueDate, assigneeName, assigneeIds, totalSubtasks } = state;
  const priority = priorityLabel ? `${priorityLabel} priority` : "";
  const others = (assigneeIds?.length ?? 1) - 1;
  const people = assigneeName && (others > 0 ? `${assigneeName} and ${others} more` : assigneeName);
  const dueDay = dueDate?.slice(0, 10) ?? "";
  const due = dueDay && `Due ${formatDateShort(dueDay)}`;
  const late = !!due && !isMentionOver(urn, state) && dueDay < zonedDayKey(new Date(now));
  return [
    statusLabel
      ? {
          lead: { text: statusLabel, color: state.statusColor },
          text: priority ? `, ${priority}` : "",
        }
      : { text: listed(typeWord("TASK"), priority) },
    late
      ? { lead: { text: due, tone: "danger" }, text: people ? `, ${people}` : "" }
      : { text: listed(due, people) },
    {
      text: listed(
        !!totalSubtasks && `${state.completedSubtasks ?? 0} of ${totalSubtasks} subtasks`,
        !!state.blockedByCount && `Blocked by ${state.blockedByCount}`,
        state.projectName,
      ),
    },
  ];
}

/** The first words of a note, without its title, which the card has already. */
function beginning({ title = "", description = "" }: MentionState): string {
  const words = description.replace(/\s+/g, " ").trim();
  return (words.startsWith(title) ? words.slice(title.length) : words).trim();
}

/** What a card says below the name, the most important line first. */
export function cardFacts(
  urn: string,
  state: MentionState | undefined,
  now: number,
): readonly CardFact[] {
  const plain = () => mentionDetails(urn, state, now).map((text) => ({ text }));
  const facts = (): CardFact[] => {
    if (state?.availability === "restricted") return [{ text: NO_ACCESS }];
    if (state?.availability === "unavailable") return [{ text: NO_ANSWER }];
    if (state?.availability !== "available") return plain();
    const type = urnTypeOf(urn);
    switch (type) {
      case "TASK":
        return taskFacts(urn, state, now);
      case "CALENDAR_EVENT":
        return [...timeFacts(urn, state, now), { text: state.location ?? "" }];
      case "CALL":
        return timeFacts(urn, state, now);
      case "PROJECT":
        return state.totalTasks
          ? [
              ...plain(),
              { text: "", percent: (100 * (state.completedTasks ?? 0)) / state.totalTasks },
            ]
          : plain();
      case "FILE":
        return [
          {
            text: listed(
              fileType(state) ?? typeWord(type),
              !!state.fileSize && formatSize(state.fileSize),
            ),
          },
          { text: state.parentLabel ?? "" },
        ];
      case "NOTE":
        return state.nodeType === "FOLDER"
          ? plain()
          : [{ text: listed(typeWord(type), state.parentLabel) }, { text: beginning(state) }];
      case "CHAT_MESSAGE":
        return [
          { text: state.senderName ? `From ${state.senderName}` : typeWord(type) },
          { text: state.parentLabel ?? "" },
        ];
      case "TAG":
        return [
          { text: typeWord(type) },
          { text: state.usageCount === undefined ? "" : `On ${counted(state.usageCount, "item")}` },
        ];
      default:
        return plain();
    }
  };
  return facts()
    .filter(({ text, lead, percent }) => text || lead || percent !== undefined)
    .slice(0, cardLines(urn));
}

/** The call a card can join: a channel of Uniffy or the address of another service. */
export function eventCall(
  urn: string,
  state: MentionState | undefined,
  now: number,
): { channelId: string } | { url: string } | null {
  if (urnTypeOf(urn) !== "CALENDAR_EVENT" || state?.availability !== "available") return null;
  const end = spanOf(urn, state)?.end;
  if (isMentionOver(urn, state) || end === undefined || end <= now) return null;
  if (state.channelId) return { channelId: state.channelId };
  // The address comes from another person, so it may not start any app.
  return /^https?:/i.test(state.meetingUrl ?? "") ? { url: state.meetingUrl! } : null;
}
