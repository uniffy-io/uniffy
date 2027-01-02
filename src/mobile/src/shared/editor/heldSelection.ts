import { afterDrawn } from "@shared/editor/afterDrawn";
import { placeAhead } from "@shared/editor/placeAhead";
import type { TextSelection } from "@shared/mentions/shownText";

const HOLD_MS = 800;
const MAX_CORRECTIONS = 3;

type Held = {
  selection: TextSelection;
  since: number;
  corrections: number;
  isDrawn: boolean;
  /** The last other place that the input told. */
  told: TextSelection | null;
};

/**
 * Keeps the cursor of an input where a text that was not typed needs it. Android shows the text of a
 * render and runs its commands in either order, and the cursor keeps its distance to the end. So a
 * command goes out only for a place that the text does not bring by itself, and a wrong one is
 * corrected once the text is there.
 */
export function createHeldSelection(
  select: (selection: TextSelection) => void,
  isTextLater: boolean,
) {
  let held: Held | null = null;
  let callOff = () => {};
  // The cursor of the input in the text that it has, as far as that is known.
  let caret: number | null = null;

  const correct = (now: Held) => {
    now.corrections += 1;
    select(now.selection);
    caret = now.selection.start;
  };
  const expect = (selection: TextSelection): Held => {
    callOff();
    held = {
      selection,
      since: Date.now(),
      corrections: 0,
      isDrawn: !isTextLater,
      told: null,
    };
    return held;
  };
  return {
    /** The next render brings a text with the cursor here. Places of the old text do not count. */
    expect: (selection: TextSelection): void => {
      expect(selection);
    },
    /** `growth` is by how much the text of this render is longer than the one in the input. */
    hold: (selection: TextSelection, growth = 0): void => {
      const now = expect(selection);
      const ahead = isTextLater ? placeAhead(selection, growth) : null;
      if (growth === 0 || !ahead || ahead.start !== caret) select(ahead ?? selection);
      caret = selection.start === selection.end ? selection.start : null;
      if (now.isDrawn) return;
      callOff = afterDrawn(() => {
        now.isDrawn = true;
        now.since = Date.now();
        if (now.told) correct(now);
      });
    },
    /** A key left the cursor here. */
    keyAt: (at: number | undefined): void => {
      caret = at ?? null;
    },
    release: (): void => {
      callOff();
      held = null;
    },
    /** False for a place that the input took by itself. It is corrected then. */
    accept: ({ start, end }: TextSelection): boolean => {
      caret = start === end ? start : null;
      const now = held;
      if (!now || Date.now() - now.since > HOLD_MS || now.corrections >= MAX_CORRECTIONS) {
        return true;
      }
      const isRight = start === now.selection.start && end === now.selection.end;
      now.told = isRight ? null : { start, end };
      if (isRight) return true;
      if (now.isDrawn) correct(now);
      return false;
    },
  };
}
