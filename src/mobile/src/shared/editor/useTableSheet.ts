import { useCallback, useState } from "react";
import { showClosed } from "@shared/editor/closedBlocks";
import { putBlock, placeForBlock } from "@shared/editor/insertBlock";
import { openTable, saveTable, type OpenedTable } from "@shared/editor/tables/saveTable";
import { emptyTable, sameTable, type Table } from "@shared/editor/tables/table";
import { applyEdits, writeTable, type SourceEdit } from "@shared/editor/tables/tableSource";
import { lineStartOf } from "@shared/lib/lineStart";
import { transformIndex, type Delta } from "@shared/lib/textDelta";
import {
  toShownIndex,
  toSourceIndex,
  type ShownEdit,
  type ShownText,
  type TextSelection,
} from "@shared/mentions/shownText";
import { carryPlaces } from "@shared/mentions/uploadSigns";

const NEW_COLUMNS = 3;
const NEW_ROWS = 3;

export type TableSheetState = { opened: OpenedTable | null; table: Table };
export type TableRefusal = "gone" | "clash" | "locked";

type Editor = {
  editable: boolean;
  getShown: () => ShownText;
  getSource: () => string;
  getSelection: () => TextSelection;
  edit: (change: (shown: ShownText, selection: TextSelection) => ShownEdit) => TextSelection;
  /** Brings in what others wrote, before the table is compared with it. */
  takeRemote: () => void;
  /** Sends one version of the source as a change of its own. */
  push: (source: string, from: string) => void;
};

function deltaOf(edits: readonly SourceEdit[]): Delta {
  let at = 0;
  return edits.flatMap(({ start, end, insert }) => {
    const retain = start - at;
    at = end;
    return [{ retain }, { insert }, { delete: end - start }].filter((op) =>
      "insert" in op ? op.insert : "delete" in op ? op.delete : op.retain,
    );
  });
}

/** Whether the cursor stands at a table, closed or written out. */
export function isInTable({ text, pieces }: ShownText, at: number): boolean {
  if (pieces.some(({ kind, start, end }) => kind === "table" && start <= at && at <= end)) {
    return true;
  }
  return /^[ \t>]*\|/.test(text.slice(lineStartOf(text, at)));
}

/** The table at the cursor, or a new one, in a sheet of its own. Others go on writing behind it. */
export function useTableSheet({
  editable,
  getShown,
  getSource,
  getSelection,
  edit,
  takeRemote,
  push,
}: Editor) {
  const [state, setState] = useState<TableSheetState | null>(null);

  /** Opens the table at a place of the shown text, or a new one. */
  const open = useCallback(
    (at?: number) => {
      const index = toSourceIndex(getShown(), at ?? getSelection().start);
      const opened = openTable(getSource(), index);
      setState({ opened, table: opened?.table ?? emptyTable(NEW_COLUMNS, NEW_ROWS) });
    },
    [getShown, getSource, getSelection],
  );

  const close = useCallback(() => setState(null), []);

  const write = useCallback(
    (edits: readonly SourceEdit[]) => {
      const source = getSource();
      // Cell by cell, so a change of somebody else between two of them stays.
      for (let i = edits.length - 1; i > 0; i -= 1)
        push(applyEdits(source, edits.slice(i)), source);
      const delta = deltaOf(edits);
      edit((shown, { start }) => {
        const next = carryPlaces(
          shown,
          showClosed(applyEdits(source, edits)),
          (index) => transformIndex(index, delta, true),
          start,
        );
        return { shown: next.shown, selection: { start: next.caret, end: next.caret } };
      });
    },
    [getSource, push, edit],
  );

  const insertAt = useCallback(
    (table: Table, place?: (shown: ShownText) => number) =>
      edit((shown, selection) => {
        const at = placeForBlock(shown, place?.(shown) ?? selection.end);
        const range = { start: at, end: at };
        return putBlock(shown, range, writeTable(table), place ? selection : range);
      }),
    [edit],
  );

  /** Null when the table is in the text now. */
  const save = useCallback(
    (table: Table): TableRefusal | null => {
      if (!editable) return "locked";
      takeRemote();
      if (!state?.opened) {
        insertAt(table);
      } else if (!sameTable(state.opened.table, table)) {
        const saved = saveTable(state.opened, table, getSource());
        if ("refused" in saved) return saved.refused;
        write(saved.edits);
      }
      close();
      return null;
    },
    [editable, takeRemote, state, insertAt, getSource, write, close],
  );

  /** Puts the table below what others made of it, so both stay. */
  const saveAsNew = useCallback(
    (table: Table) => {
      if (!state?.opened) return;
      takeRemote();
      const saved = saveTable(state.opened, table, getSource());
      const after = "refused" in saved ? saved.after : 0;
      if ("refused" in saved) insertAt(table, (shown) => toShownIndex(shown, after));
      else write(saved.edits);
      close();
    },
    [state, takeRemote, getSource, insertAt, write, close],
  );

  return { state, open, close, save, saveAsNew };
}
