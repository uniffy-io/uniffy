import { lineStartOf } from "@shared/lib/lineStart";
import { diffStrings, type TextDelta } from "@shared/lib/textDiff";
import {
  comeBack,
  readChange,
  showSource,
  splice,
  typeInto,
  type ShownEdit,
  type ShownText,
  type TextSelection,
} from "@shared/mentions/shownText";

/** A key pressed just before the field shows another text still reports the one from before. */
const LATE_KEY_MS = 500;
/** An input shows no answer while keys follow each other faster than it comes back. */
const UNSEEN_MS = 2_000;
/** Undo and the word suggestions of a keyboard take letters out and put them back right after. */
const REPAIR_CHANGES = 4;

/** Keys that follow each other this fast are undone together. */
const ONE_RUN_MS = 1_500;
const MOST_STEPS = 100;

/**
 * Whether a key at the cursor can have made a change. The undo of a keyboard keeps places of its
 * own, which are wrong once the app changed the text, and then it tears words in other lines.
 */
function isByHand(
  { text }: ShownText,
  { index, deleteCount, insert }: TextDelta,
  selection: TextSelection,
): boolean {
  const end = index + deleteCount;
  if (selection.start !== selection.end) return index <= selection.end && end >= selection.start;
  const at = selection.start;
  // For Enter, Android tells the new cursor before it tells the text.
  const touches = index === at || end === at || index + insert.length === at;
  if (touches && (deleteCount === 0 || insert === "")) return true;
  const lineStart = lineStartOf(text, at);
  const lineEnd = text.indexOf("\n", at);
  // Words that the keyboard corrects stand in the line of the cursor.
  const isInLine = index >= lineStart && end <= (lineEnd === -1 ? text.length : lineEnd);
  return isInLine && deleteCount > 0 && insert !== "";
}

/** Whether a key at a place, or in place of a selection, makes `next` out of a text. */
function isKeyAt(
  text: string,
  next: string,
  { start, end }: TextSelection,
  caret: number | undefined,
): boolean {
  if (start === end && start > 0 && next.length === text.length - 1) {
    return next === text.slice(0, start - 1) + text.slice(start);
  }
  const behind = text.length - end;
  return (
    (caret === undefined || caret === next.length - behind) &&
    next.length >= start + behind &&
    next.startsWith(text.slice(0, start)) &&
    next.endsWith(text.slice(end))
  );
}

function distance(from: string, to: string): number {
  const change = diffStrings(from, to);
  return change ? change.deleteCount + change.insert.length : 0;
}

/** Whether a key explains `text` better in one text than in the other one. */
function isCloser(one: ShownText, other: ShownText, text: string): boolean {
  return text !== one.text && distance(one.text, text) < distance(other.text, text);
}

/**
 * Whether a key changed the text from before an answer. A word with a space can be as far from a new
 * bullet as from the empty line, and then the place of the key tells.
 */
function isLateKey(
  typed: ShownText,
  shown: ShownText,
  text: string,
  selection: TextSelection,
  caret: number | undefined,
): boolean {
  if (text === typed.text) return false;
  const closer = distance(shown.text, text) - distance(typed.text, text);
  return closer > 0 || (closer === 0 && !isKeyAt(shown.text, text, selection, caret));
}

/** What a field adds to a key. */
export type Answer = ShownEdit & {
  /** The key alone would have left a text that no person wants, so undo does not go back to it. */
  isRepair?: boolean;
};

export interface FieldRules {
  /** What the field shows for a source. */
  show?: (source: string) => ShownText;
  /** What a key brings with it, such as the next bullet after Enter. `caret` is behind the key. */
  answer?: (before: ShownText, typed: ShownText, change: TextDelta, caret: number) => Answer | null;
}

/** The text of one input. The input reports whole texts, and this keeps the pieces in them. */
export interface ShownField {
  current: () => ShownText;
  /** Shows a text that did not come from a key. */
  show: (next: ShownText) => ShownText;
  /** Shows a text that a button made out of the current one. Undo goes back to that. */
  edit: (next: ShownText, selection: TextSelection) => ShownText;
  /** Shows a text that others changed, while a key may still be on its way. `selection` is the one before it. */
  merge: (next: ShownText, selection?: TextSelection) => ShownText;
  /** Puts a text back before what was typed since. */
  giveBack: (text: ShownText) => ShownText;
  /**
   * Takes what the input reports. `caret` is its cursor by then, where the platform tells it. A busy app
   * hears of a key long after `pressedAt`.
   */
  type: (text: string, selection: TextSelection, caret?: number, pressedAt?: number) => ShownText;
  /** Where the cursor belongs when the last key was given more than it typed. */
  cursor: () => TextSelection | null;
  /** The text that the last key changed. It can be one from before a merge. */
  origin: () => ShownText;
  /** The text went to the input. Keys from before that can wait for it longer than an answer counts. */
  handedOver: () => void;
  /** The input reports a cursor. At the place of an answer it tells that the answer is on screen. */
  selected: (selection: TextSelection) => void;
}

const caretAt = (index: number): TextSelection => ({ start: index, end: index });

/** So many merges can pass while a key is on its way from a busy phone. */
const MOST_EARLIER = 3;

export function createShownField(source = "", rules: FieldRules = {}): ShownField {
  let shown = (rules.show ?? showSource)(source);
  let cursor: TextSelection | null = null;
  let origin = shown;
  // What the input showed before each merge, until a key tells which text it followed.
  let earlier: { shown: ShownText; selection: TextSelection | null }[] = [];
  let returned: { text: ShownText; typed: ShownText; at: number } | null = null;
  // What the input holds until it shows the answer, and its cursor in both.
  let answered: {
    typed: ShownText;
    from: number;
    to: number;
    by: Answer;
    at: number;
    isSeen: boolean;
  } | null = null;
  let broken: { text: string; shown: ShownText; caret: number | null; changes: number }[] = [];

  // Where undo goes back to, for a field that changes more than a key does.
  let past: { shown: ShownText; selection: TextSelection }[] = [];
  let lastKey: { isInsert: boolean; at: number } | null = null;
  let changedAt = 0;

  const remember = (selection: TextSelection) => {
    past = [...past.slice(-MOST_STEPS), { shown, selection }];
    lastKey = null;
  };
  const rememberKey = ({ index, deleteCount, insert }: TextDelta) => {
    const isInsert = insert !== "";
    const isRun =
      lastKey?.isInsert === isInsert &&
      Date.now() - lastKey.at < ONE_RUN_MS &&
      !insert.includes("\n");
    if (!isRun) remember(caretAt(index + deleteCount));
    lastKey = { isInsert, at: Date.now() };
  };

  const show = (next: ShownText) => {
    past = [];
    lastKey = null;
    changedAt = Date.now();
    shown = next;
    cursor = null;
    earlier = [];
    returned = null;
    answered = null;
    broken = [];
    return shown;
  };

  /** The text that a key changed. The input can report one from before the merges it did not show. */
  const followed = (
    text: string,
    selection: TextSelection,
    caret: number | undefined,
  ): ShownText => {
    // Only the text on the screen can have words selected since the last merge.
    const isSelected = selection.start !== selection.end;
    if (isSelected && isKeyAt(shown.text, text, selection, caret)) return shown;
    const others = earlier.filter((other) => isCloser(other.shown, shown, text));
    const exact = others.find((other) =>
      [other.selection, selection].some(
        (place) => place && isKeyAt(other.shown.text, text, place, caret),
      ),
    );
    const isKey = isKeyAt(shown.text, text, selection, caret);
    if (exact || isKey) return exact?.shown ?? shown;
    return others.reduce(
      (best, other) => (isCloser(other.shown, best, text) ? other.shown : best),
      shown,
    );
  };

  const change = (
    from: ShownText,
    text: string,
    selection: TextSelection,
    caret: number | undefined,
  ): ShownText => {
    const delta = readChange(from, text, selection, caret);
    const typed = typeInto(from, text, selection, caret);
    if (typed.pieces.length < from.pieces.length) {
      broken.push({ text: from.text, shown: from, caret: null, changes: 0 });
    }
    if (!delta) return typed;

    const end = delta.index + delta.insert.length;
    const behind = caret ?? end;
    const answer = rules.answer?.(from, typed, delta, behind);
    if (!answer) return typed;
    lastKey = null;
    changedAt = Date.now();
    cursor = answer.selection;
    answered = {
      typed,
      from: behind,
      to: cursor.start,
      by: answer,
      at: Date.now(),
      isSeen: false,
    };
    if (answer.isRepair && answer.shown !== from) {
      const caretBefore = delta.index + delta.deleteCount;
      broken.push({ text, shown: from, caret: caretBefore, changes: 0 });
    }
    return answer.shown;
  };

  /** The text from before a loss that the keyboard takes back. */
  const takeBack = (text: string): ShownText | null => {
    const whole = broken.findLast((state) => state.text === text);
    broken = broken
      .map((state) => ({ ...state, changes: state.changes + 1 }))
      .filter((state) => state.changes < REPAIR_CHANGES && state !== whole);
    if (whole?.caret != null) cursor = caretAt(whole.caret);
    return whole?.shown ?? null;
  };

  /** A key that was pressed before the input showed the answer goes behind it. */
  const typeLate = (
    last: NonNullable<typeof answered>,
    text: string,
    selection: TextSelection,
    caret: number | undefined,
  ): ShownText => {
    const delta = readChange(last.typed, text, selection, caret);
    const typed = typeInto(last.typed, text, selection, caret);
    if (!delta) return shown;
    const { index, deleteCount, insert } = delta;
    const at = last.to + index - last.from;
    const taken = last.typed.text.slice(index, index + deleteCount);
    if (index >= last.from && shown.text.startsWith(taken, at)) {
      const next = splice(shown, at, at + deleteCount, insert);
      const end = at + insert.length;
      const answer = rules.answer?.(shown, next, { index: at, deleteCount, insert }, end);
      if (answer) remember(caretAt(at));
      shown = answer?.shown ?? next;
      cursor = answer?.selection ?? caretAt(end);
      const places = answer ? { from: index + insert.length, to: cursor.start, by: answer } : last;
      answered = { ...places, typed, at: Date.now(), isSeen: false };
    } else if (last.by.isRepair) {
      cursor = last.by.selection;
      answered = { ...last, typed, at: Date.now(), isSeen: false };
    } else {
      answered = null;
      shown = typed;
    }
    return shown;
  };

  return {
    current: () => shown,
    show,
    edit: (next, selection) => {
      remember(selection);
      const steps = past;
      show(next);
      past = steps;
      return shown;
    },
    cursor: () => cursor,
    handedOver: () => {
      if (answered) answered.at = Date.now();
      else if (earlier.length > 0) changedAt = Date.now();
    },
    selected: ({ start, end }) => {
      if (answered && cursor?.start === start && cursor.end === end) answered.isSeen = true;
    },
    merge: (next, selection) => {
      const previous = { shown, selection: selection ?? null };
      const others = earlier;
      show(next);
      // The same text has nothing to tell apart, and its pieces are newer.
      const isSame = previous.shown.text === next.text;
      earlier = [...(isSame ? [] : [previous]), ...others].slice(0, MOST_EARLIER);
      return shown;
    },
    origin: () => origin,
    giveBack: (text) => {
      const typed = shown;
      show(comeBack(text, typed));
      returned = { text, typed, at: Date.now() };
      return shown;
    },
    type: (text, selection, caret, pressedAt = Date.now()) => {
      cursor = null;
      origin = shown;
      if (text === shown.text) return shown;
      const whole = takeBack(text);
      if (whole) {
        earlier = [];
        returned = null;
        answered = null;
        shown = whole;
        return shown;
      }
      // An input can repeat what it reported before it showed the newer text.
      const isRepeat = answered?.typed.text === text && !answered.isSeen;
      if (answered && isRepeat && pressedAt - answered.at < LATE_KEY_MS) {
        const { from, to } = answered;
        cursor = caretAt(to + Math.max((caret ?? from) - from, 0));
        return shown;
      }
      const isOld = earlier.some((other) => other.shown.text === text);
      if (isOld && pressedAt - changedAt < LATE_KEY_MS) {
        cursor = selection;
        return shown;
      }
      if (
        returned &&
        pressedAt - returned.at < LATE_KEY_MS &&
        isCloser(returned.typed, shown, text)
      ) {
        returned.typed = typeInto(returned.typed, text, selection, caret);
        shown = comeBack(returned.text, returned.typed);
        return shown;
      }
      if (
        answered &&
        pressedAt - answered.at < UNSEEN_MS &&
        isLateKey(answered.typed, shown, text, selection, caret)
      ) {
        return typeLate(answered, text, selection, caret);
      }
      const from = followed(text, selection, caret);
      origin = from;
      earlier = [];
      returned = null;
      answered = null;
      if (rules.answer && from === shown) {
        const delta = readChange(shown, text, selection, caret);
        const isLate = pressedAt - changedAt < LATE_KEY_MS;
        if (delta && !isLate && !isByHand(shown, delta, selection)) {
          const last = past.at(-1);
          past = past.slice(0, -1);
          lastKey = null;
          shown = last?.shown ?? shown;
          cursor = last?.selection ?? selection;
          return shown;
        }
        if (delta) rememberKey(delta);
      }
      shown = change(from, text, selection, caret);
      return shown;
    },
  };
}
