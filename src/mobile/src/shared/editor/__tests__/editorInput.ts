import { showClosed } from "@shared/editor/closedBlocks";
import { EDITOR_RULES } from "@shared/editor/editorRules";
import { createShownField } from "@shared/mentions/shownField";
import { sourceOf } from "@shared/mentions/shownText";

/** An editor that holds the cursor where a key leaves it. */
export function editor(marked: string) {
  const at = marked.indexOf("^");
  const source = marked.replace("^", "");
  const field = createShownField(source, EDITOR_RULES);
  const before = showClosed(source.slice(0, at)).text.length;
  let caret = { start: before, end: before };
  const press = (start: number, end: number, insert: string) => {
    const { text } = field.current();
    const behind = start + insert.length;
    field.type(text.slice(0, start) + insert + text.slice(end), caret, behind);
    caret = field.cursor() ?? { start: behind, end: behind };
    field.selected(caret);
  };
  const self = {
    field,
    type: (insert: string) => {
      press(caret.start, caret.end, insert);
      return self;
    },
    backspace: () => {
      press(caret.start - 1, caret.start, "");
      return self;
    },
    moveTo: (word: string, offset = 0) => {
      const place = field.current().text.indexOf(word) + offset;
      caret = { start: place, end: place };
      return self;
    },
    select: (start: number, end: number) => {
      caret = { start, end };
      return self;
    },
    /** What the keyboard puts back, whatever the field shows. */
    report: (text: string, behind?: number, pressedAt?: number) => {
      field.type(text, caret, behind, pressedAt);
      caret = field.cursor() ?? caret;
      return self;
    },
    get shown() {
      const { text } = field.current();
      return `${text.slice(0, caret.start)}^${text.slice(caret.start)}`;
    },
    get source() {
      return sourceOf(field.current());
    },
  };
  return self;
}
