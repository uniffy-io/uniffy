import {
  splice,
  type ShownEdit,
  type ShownText,
  type TextSelection,
} from "@shared/mentions/shownText";

/** A change in places of the text before all of them. Changes do not overlap. */
export type Change = {
  start: number;
  end: number;
  insert: string | ShownText;
  /** A cursor at this place stays in front of it. */
  behind?: boolean;
};

export const caretAt = (index: number): TextSelection => ({ start: index, end: index });

const lengthOf = (insert: string | ShownText) =>
  typeof insert === "string" ? insert.length : insert.text.length;

/** Where a place of the text is after the changes, which are in order. */
function through(index: number, changes: readonly Change[]): number {
  let shift = 0;
  for (const { start, end, insert, behind } of changes) {
    if (start > index || (behind && start === index)) break;
    if (end > index) return start + shift + lengthOf(insert);
    shift += lengthOf(insert) - (end - start);
  }
  return index + shift;
}

export function applyChanges(
  shown: ShownText,
  changes: readonly Change[],
  selection: TextSelection,
): ShownEdit {
  const sorted = [...changes].sort((a, b) => a.start - b.start || a.end - b.end);
  return {
    shown: sorted.reduceRight(
      (text, { start, end, insert }) => splice(text, start, end, insert),
      shown,
    ),
    selection: {
      start: through(selection.start, sorted),
      end: through(selection.end, sorted),
    },
  };
}

/** The part of a text between two places, with the pieces that are whole in it. */
export function partOf(shown: ShownText, { start, end }: TextSelection): ShownText {
  return {
    text: shown.text.slice(start, end),
    pieces: shown.pieces
      .filter((piece) => piece.start >= start && piece.end <= end)
      .map((piece) => ({ ...piece, start: piece.start - start, end: piece.end - start })),
  };
}
