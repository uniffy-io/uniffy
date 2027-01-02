import { keepBlocksClosed, showClosed } from "@shared/editor/closedBlocks";
import { partFormats } from "@shared/editor/inlineEdits";
import { pressBackspace, pressEnter, spaceBehindMark } from "@shared/editor/listEdits";
import { joinParagraph, standApart, startParagraph } from "@shared/editor/paragraphEdits";
import type { FieldRules } from "@shared/mentions/shownField";
import { splice, type ShownEdit } from "@shared/mentions/shownText";

/**
 * Enter, also with the word that the keyboard corrected in the same step, and with the next letter,
 * since Android tells both at once while the app is busy. Pasted lines differ.
 */
const ENTER = /^(\S*\n)(\S?)$/u;

function typeBehind({ shown, selection: { start } }: ShownEdit, letter: string): ShownEdit {
  const at = start + letter.length;
  const typed = splice(shown, start, start, letter);
  return standApart(typed, at, letter) ?? { shown: typed, selection: { start: at, end: at } };
}

/** How the text of an editor answers a key: lists and paragraphs go on, and blocks stay whole. */
export const EDITOR_RULES: FieldRules = {
  show: showClosed,
  answer: (before, typed, change, caret) => {
    const repaired = keepBlocksClosed(before, typed, change, caret);
    if (repaired) return { ...repaired, isRepair: true };
    const { index, deleteCount, insert } = change;
    const enter = ENTER.exec(insert);
    if (enter) {
      const [, line, letter] = enter;
      const at = index + line.length - 1;
      const cut = splice(typed, at, at + 1 + letter.length, "");
      const { shown, selection } = partFormats(cut, at);
      const answer = pressEnter(shown, selection.start) ?? startParagraph(shown, selection.start);
      return answer && letter ? typeBehind(answer, letter) : answer;
    }
    if (deleteCount === 0) {
      return (
        spaceBehindMark(before, typed, index, insert) ??
        standApart(typed, index + insert.length, insert)
      );
    }
    if (deleteCount > 1 || insert) return null;
    return joinParagraph(before, index + 1) ?? pressBackspace(before, index + 1);
  },
};
