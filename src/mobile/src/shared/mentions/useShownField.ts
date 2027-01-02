import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createShownField, type FieldRules } from "@shared/mentions/shownField";
import {
  aroundPieces,
  NO_TEXT,
  showSource,
  sourceOf,
  type ShownEdit,
  type ShownText,
  type TextSelection,
} from "@shared/mentions/shownText";

/**
 * Text of an input that shows mentions, tags and media by their names and keeps their source.
 * `onEdit` runs for each change of a person and for nothing else, so what is loaded, merged or
 * brought back is never sent by itself. `from` is the text that was changed, which can be one from
 * before a merge. `rules` are read once.
 */
export function useShownField(
  initialSource = "",
  onEdit?: (shown: ShownText, from: ShownText) => void,
  rules?: FieldRules,
) {
  const [field] = useState(() => createShownField(initialSource, rules));
  const [showsSource] = useState(() => rules?.show ?? showSource);
  const [shown, setShown] = useState(field.current);
  const [selection, setSelection] = useState<TextSelection>({ start: 0, end: 0 });
  const selectionRef = useRef(selection);
  const onEditRef = useRef(onEdit);
  useEffect(() => {
    onEditRef.current = onEdit;
  });

  useLayoutEffect(() => field.handedOver(), [field, shown]);

  const select = useCallback((next: TextSelection) => {
    selectionRef.current = next;
    setSelection(next);
  }, []);

  const onChangeText = useCallback(
    (text: string, caret?: number, pressedAt?: number) => {
      const previous = field.current();
      const next = field.type(text, selectionRef.current, caret, pressedAt);
      const cursor = field.cursor();
      if (cursor) select(cursor);
      if (next === previous) return;
      setShown(next);
      onEditRef.current?.(next, field.origin());
    },
    [field, select],
  );

  const onSelectionChange = useCallback(
    (e: { nativeEvent: { selection: TextSelection } }) => {
      field.selected(e.nativeEvent.selection);
      select(e.nativeEvent.selection);
    },
    [field, select],
  );

  /** A change by a button. Returns the selection that belongs to it. */
  const edit = useCallback(
    (change: (shown: ShownText, selection: TextSelection) => ShownEdit): TextSelection => {
      const current = field.current();
      const before = aroundPieces(current, selectionRef.current);
      const next = change(current, before);
      select(next.selection);
      if (next.shown !== current) {
        setShown(field.edit(next.shown, before));
        onEditRef.current?.(next.shown, current);
      }
      return next.selection;
    },
    [field, select],
  );

  /** A change that no person makes, while a key may be on its way. */
  const editByItself = useCallback(
    (change: (shown: ShownText, selection: TextSelection) => ShownEdit): TextSelection => {
      const current = field.current();
      const next = change(current, aroundPieces(current, selectionRef.current));
      const before = selectionRef.current;
      if (next.shown === current) return before;
      select(next.selection);
      setShown(field.merge(next.shown, before));
      onEditRef.current?.(next.shown, current);
      return next.selection;
    },
    [field, select],
  );

  const show = useCallback((next: ShownText) => setShown(field.show(next)), [field]);
  const load = useCallback((source: string) => show(showsSource(source)), [show, showsSource]);
  /** Shows what others changed. `place` is where the cursor belongs then. */
  const merge = useCallback(
    (next: ShownText, place?: TextSelection) => {
      const before = selectionRef.current;
      if (place) select(place);
      setShown(field.merge(next, before));
    },
    [field, select],
  );

  /** Empties the field. The function it returns puts the text back before what was typed since. */
  const take = useCallback(() => {
    const taken = field.current();
    show(NO_TEXT);
    return () => setShown(field.giveBack(taken));
  }, [field, show]);

  const getSelection = useCallback(() => selectionRef.current, []);
  const getSource = useCallback(() => sourceOf(field.current()), [field]);

  return {
    shown,
    selection,
    onChangeText,
    onSelectionChange,
    edit,
    editByItself,
    show,
    load,
    merge,
    take,
    getShown: field.current,
    /** Where the cursor belongs when the last key was given more than it typed. */
    getCursor: field.cursor,
    getSelection,
    getSource,
  };
}
