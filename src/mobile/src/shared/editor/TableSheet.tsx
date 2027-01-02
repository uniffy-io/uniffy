import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Alert, ScrollView, StyleSheet, View, useWindowDimensions } from "react-native";
import type { TextInput } from "react-native";
import {
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  At,
  ColumnsPlusLeft,
  ColumnsPlusRight,
  Minus,
  Plus,
  RowsPlusBottom,
  RowsPlusTop,
  TextAlignCenter,
  TextAlignLeft,
  TextAlignRight,
  Trash,
} from "phosphor-react-native";
import type { Icon as PhosphorIcon } from "phosphor-react-native";
import { AppText } from "@shared/components/AppText";
import { BottomSheet } from "@shared/components/BottomSheet";
import { Button } from "@shared/components/Button";
import { FormNotice } from "@shared/components/FormNotice";
import { IconButton } from "@shared/components/IconButton";
import { SegmentedControl } from "@shared/components/SegmentedControl";
import { SheetHeader } from "@shared/components/SheetHeader";
import { useFills } from "@shared/components/surfaceLevel";
import { TextField } from "@shared/components/TextField";
import { Touch } from "@shared/components/Touch";
import { useTheme } from "@shared/hooks/useTheme";
import { focusField } from "@shared/lib/focusField";
import type { Inline } from "@shared/markdown/markdownTree";
import { plainText } from "@shared/markdown/markdownTree";
import { parseMarkdown } from "@shared/markdown/parseMarkdown";
import { RichText } from "@shared/markdown/RichText";
import { columnNeeds, columnWidths } from "@shared/markdown/tableLayout";
import { insertMention, sourceOf } from "@shared/mentions/shownText";
import { useShownField } from "@shared/mentions/useShownField";
import { useMentionSearch } from "@shared/mentions/mentionSearch";
import type { ReferenceItem } from "@core/providers/UniffyContext";
import {
  addColumn,
  addRow,
  alignColumn,
  cellOf,
  isColumnEmpty,
  isRowEmpty,
  moveColumn,
  moveRow,
  removeColumn,
  removeRow,
  sameTable,
  setCell,
  type Align,
  type Row,
  type Table,
} from "@shared/editor/tables/table";
import { cellSource } from "@shared/editor/tables/tableSource";
import type { TableRefusal, TableSheetState } from "@shared/editor/useTableSheet";
import { withAlpha } from "@theme/colorUtils";
import { GUTTER, RADIUS, SPACE, TOUCH } from "@theme/tokens";
import { perPlatform } from "@theme/platform";
import { FONT, TYPE } from "@theme/typography";

const CELL_PADDING = 10;
// An empty column still takes a finger.
const NARROWEST = 56;
const ROW = perPlatform(TOUCH);
// What the tools work on. Quieter than the edge of the chosen cell.
const TINT = 0.14;
// Keeps the neighbours of the chosen cell in sight.
const MARGIN = SPACE.xxl;

type Spot = { row: number; column: number };
type Part = "row" | "column";

const PARTS = [
  { value: "row", label: "Row" },
  { value: "column", label: "Column" },
] as const;

const ALIGNMENTS = [
  { align: "left", label: "Align left", icon: TextAlignLeft },
  { align: "center", label: "Align in the middle", icon: TextAlignCenter },
  { align: "right", label: "Align right", icon: TextAlignRight },
] as const;

const REFUSALS: Record<TableRefusal, string> = {
  clash:
    "Somebody else changed the same part of this table. Add yours below it, and nothing is lost.",
  gone: "Somebody else deleted this table. You can add yours again.",
  locked: "You can no longer edit this text. Copy what you need before you close the table.",
};

/** The words of a cell as the page shows them. */
function cellWords(text: string): Inline[] {
  const source = cellSource(text);
  if (!source) return [];
  const [table] = parseMarkdown(`| ${source} |\n| - |`, "space");
  return table?.type === "table" ? (table.rows[0]?.[0] ?? []) : [{ type: "text", text }];
}

/** A table as a grid. One field below it writes the chosen cell. */
export function TableSheet({
  state,
  onClose,
  onSave,
  onSaveAsNew,
}: {
  state: TableSheetState | null;
  onClose: () => void;
  onSave: (table: Table) => TableRefusal | null;
  onSaveAsNew: (table: Table) => void;
}) {
  const closeRef = useRef(onClose);
  return (
    <BottomSheet visible={state !== null} onClose={() => closeRef.current()} fill>
      {state ? (
        <TableEditor
          state={state}
          onClose={onClose}
          onSave={onSave}
          onSaveAsNew={onSaveAsNew}
          askRef={closeRef}
        />
      ) : null}
    </BottomSheet>
  );
}

function TableEditor({
  state,
  onClose,
  onSave,
  onSaveAsNew,
  askRef,
}: {
  state: TableSheetState;
  onClose: () => void;
  onSave: (table: Table) => TableRefusal | null;
  onSaveAsNew: (table: Table) => void;
  /** What the scrim, the grabber and Back do while the table is open. */
  askRef: React.RefObject<() => void>;
}) {
  const { ReferenceSheet } = useMentionSearch();
  const [table, setTable] = useState(state.table);
  const [spot, setSpot] = useState<Spot>({ row: 0, column: 0 });
  const [part, setPart] = useState<Part>("row");
  const [refused, setRefused] = useState<TableRefusal | null>(null);
  const [picking, setPicking] = useState(false);
  const fieldRef = useRef<TextInput>(null);
  const spotRef = useRef(spot);

  const { shown, onChangeText, onSelectionChange, edit, load, getShown } = useShownField(
    cellOf(table.rows[0], table.columns[0].id),
    (next) => {
      const { row, column } = spotRef.current;
      setTable((now) => setCell(now, row, now.columns[column].id, sourceOf(next)));
    },
  );

  const choose = useCallback(
    (next: Spot, from: Table) => {
      spotRef.current = next;
      setSpot(next);
      load(cellOf(from.rows[next.row], from.columns[next.column].id));
      const end = getShown().text.length;
      focusField(fieldRef, { start: end, end });
    },
    [load, getShown],
  );

  const onChoose = useCallback((next: Spot) => choose(next, table), [choose, table]);

  useEffect(() => {
    const end = getShown().text.length;
    focusField(fieldRef, { start: end, end });
  }, [getShown]);

  const addMention = ({ label, urn }: ReferenceItem) => {
    const caret = edit((current, { start }) =>
      insertMention(current, { start, end: start }, { label, urn }),
    );
    focusField(fieldRef, caret);
  };

  const changed = !sameTable(table, state.table);
  const isNew = state.opened === null;
  const hasWords = table.rows.some((row) => !isRowEmpty(table, row));
  useEffect(() => {
    askRef.current = () => {
      if (isNew ? !hasWords : !changed) {
        onClose();
        return;
      }
      Alert.alert("Discard the changes?", "They are not in the text yet.", [
        { text: "Keep editing", style: "cancel" },
        { text: "Discard", style: "destructive", onPress: onClose },
      ]);
    };
  }, [askRef, isNew, hasWords, changed, onClose]);

  const change = (next: Table, { row, column }: Spot) => {
    setTable(next);
    choose(
      {
        row: Math.min(Math.max(0, row), next.rows.length - 1),
        column: Math.min(Math.max(0, column), next.columns.length - 1),
      },
      next,
    );
  };

  const goOn = () => {
    const lastColumn = spot.column === table.columns.length - 1;
    const next = lastColumn
      ? { row: spot.row + 1, column: 0 }
      : { row: spot.row, column: spot.column + 1 };
    if (next.row < table.rows.length) choose(next, table);
  };

  const { row, column } = spot;
  const lastRow = table.rows.length - 1;
  const lastColumn = table.columns.length - 1;
  const where = row === 0 ? "Head" : `Row ${row}`;

  return (
    <View style={styles.fill}>
      <SheetHeader
        title={isNew ? "New table" : "Table"}
        actions={[
          {
            label: isNew ? "Create" : "Save",
            onPress: () => setRefused(onSave(table)),
          },
        ]}
      />
      {isNew ? (
        <View style={styles.counts}>
          <Count
            label="Columns"
            count={table.columns.length}
            canTakeOne={lastColumn > 0 && isColumnEmpty(table, table.columns[lastColumn])}
            onAdd={() => setTable(addColumn(table, lastColumn + 1))}
            onTakeOne={() => change(removeColumn(table, lastColumn), spot)}
          />
          <Count
            label="Rows"
            count={table.rows.length}
            canTakeOne={lastRow > 0 && isRowEmpty(table, table.rows[lastRow])}
            onAdd={() => setTable(addRow(table, lastRow + 1))}
            onTakeOne={() => change(removeRow(table, lastRow), spot)}
          />
        </View>
      ) : null}
      <TableGrid table={table} spot={spot} part={part} onChoose={onChoose} />
      {refused ? (
        <View style={styles.refused}>
          <FormNotice>{REFUSALS[refused]}</FormNotice>
          {refused === "locked" ? null : (
            <Button
              size="small"
              label={refused === "gone" ? "Add it again" : "Add mine below"}
              onPress={() => onSaveAsNew(table)}
            />
          )}
        </View>
      ) : null}
      <View style={styles.tools}>
        <View style={styles.parts}>
          <SegmentedControl
            items={PARTS}
            value={part}
            onChange={setPart}
            accessibilityLabel="Tools for"
          />
        </View>
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          keyboardShouldPersistTaps="always"
          contentContainerStyle={styles.toolRow}
        >
          {part === "row" ? (
            <>
              <Tool
                icon={RowsPlusTop}
                label="Add a row above"
                onPress={() => change(addRow(table, row), spot)}
              />
              <Tool
                icon={RowsPlusBottom}
                label="Add a row below"
                onPress={() => change(addRow(table, row + 1), { row: row + 1, column })}
              />
              <Tool
                icon={ArrowUp}
                label="Move the row up"
                disabled={row === 0}
                onPress={() => change(moveRow(table, row, row - 1), { row: row - 1, column })}
              />
              <Tool
                icon={ArrowDown}
                label="Move the row down"
                disabled={row === lastRow}
                onPress={() => change(moveRow(table, row, row + 1), { row: row + 1, column })}
              />
              <Tool
                icon={Trash}
                label="Delete the row"
                danger
                disabled={lastRow === 0}
                onPress={() => change(removeRow(table, row), spot)}
              />
            </>
          ) : (
            <>
              <Tool
                icon={ColumnsPlusLeft}
                label="Add a column before"
                onPress={() => change(addColumn(table, column), spot)}
              />
              <Tool
                icon={ColumnsPlusRight}
                label="Add a column after"
                onPress={() => change(addColumn(table, column + 1), { row, column: column + 1 })}
              />
              <Tool
                icon={ArrowLeft}
                label="Move the column left"
                disabled={column === 0}
                onPress={() =>
                  change(moveColumn(table, column, column - 1), { row, column: column - 1 })
                }
              />
              <Tool
                icon={ArrowRight}
                label="Move the column right"
                disabled={column === lastColumn}
                onPress={() =>
                  change(moveColumn(table, column, column + 1), { row, column: column + 1 })
                }
              />
              {ALIGNMENTS.map(({ align, label, icon }) => {
                const active = (table.columns[column].align ?? "left") === align;
                return (
                  <Tool
                    key={align}
                    icon={icon}
                    label={label}
                    active={active}
                    onPress={() => setTable(alignColumn(table, column, align))}
                  />
                );
              })}
              <Tool
                icon={Trash}
                label="Delete the column"
                danger
                disabled={lastColumn === 0}
                onPress={() => change(removeColumn(table, column), spot)}
              />
            </>
          )}
        </ScrollView>
      </View>
      <TextField
        ref={fieldRef}
        value={shown.text}
        onChangeText={onChangeText}
        onSelectionChange={onSelectionChange}
        placeholder={`${where}, column ${column + 1}`}
        accessibilityLabel={`${where}, column ${column + 1}`}
        returnKeyType="next"
        submitBehavior="submit"
        onSubmitEditing={goOn}
        trailing={
          <IconButton
            icon={At}
            iconSize={22}
            tone="secondary"
            label="Mention"
            onPress={() => setPicking(true)}
            style={styles.mention}
          />
        }
        style={styles.field}
        testID="table-cell"
      />
      <ReferenceSheet visible={picking} onClose={() => setPicking(false)} onPick={addMention} />
    </View>
  );
}

function Tool({
  icon,
  label,
  onPress,
  active = false,
  disabled = false,
  danger = false,
}: {
  icon: PhosphorIcon;
  label: string;
  onPress: () => void;
  active?: boolean;
  disabled?: boolean;
  danger?: boolean;
}) {
  const T = useTheme();
  return (
    <View style={[styles.tool, active && { backgroundColor: T.accentSoft }]}>
      <IconButton
        icon={icon}
        iconSize={22}
        label={label}
        onPress={onPress}
        disabled={disabled}
        accessibilityState={{ selected: active }}
        tone={danger ? "danger" : "primary"}
      />
    </View>
  );
}

function Count({
  label,
  count,
  canTakeOne,
  onAdd,
  onTakeOne,
}: {
  label: string;
  count: number;
  /** A last one with words in it is deleted with its own tool. */
  canTakeOne: boolean;
  onAdd: () => void;
  onTakeOne: () => void;
}) {
  return (
    <View style={styles.count}>
      <AppText variant="subhead" tone="secondary">
        {label}
      </AppText>
      <View style={styles.stepper}>
        <IconButton
          icon={Minus}
          iconSize={18}
          kind="soft"
          size={32}
          label={`One less, ${label}`}
          disabled={!canTakeOne}
          onPress={onTakeOne}
        />
        <AppText variant="headline" style={styles.number}>
          {String(count)}
        </AppText>
        <IconButton
          icon={Plus}
          iconSize={18}
          kind="soft"
          size={32}
          label={`One more, ${label}`}
          onPress={onAdd}
        />
      </View>
    </View>
  );
}

function TableGrid({
  table,
  spot,
  part,
  onChoose,
}: {
  table: Table;
  spot: Spot;
  part: Part;
  onChoose: (spot: Spot) => void;
}) {
  const T = useTheme();
  const window = useWindowDimensions();
  const down = useRef<ScrollView>(null);
  const across = useRef<ScrollView>(null);
  const view = useRef({ x: 0, y: 0, width: window.width, height: 0 });
  const rowPlaces = useRef(new Map<string, { y: number; height: number }>());

  const words = useMemo(
    () => table.rows.map((row) => table.columns.map(({ id }) => cellWords(cellOf(row, id)))),
    [table],
  );
  const widths = useMemo(() => {
    const needs = columnNeeds(words, TYPE.subhead.fontSize * window.fontScale).map(
      ({ line, word }) => ({ line: Math.max(NARROWEST, line), word: Math.max(NARROWEST, word) }),
    );
    const room = window.width - 2 * GUTTER - 2 * StyleSheet.hairlineWidth;
    return columnWidths(needs, room, 2 * CELL_PADDING);
  }, [words, window]);

  const { row, column } = spot;
  const rowId = table.rows[row]?.id;
  const reveal = useCallback(() => {
    const { x, y, width, height } = view.current;
    const left = widths.slice(0, column).reduce((sum, value) => sum + value, GUTTER);
    const right = left + (widths[column] ?? 0);
    if (left - MARGIN < x) across.current?.scrollTo({ x: Math.max(0, left - MARGIN) });
    else if (right + MARGIN > x + width) across.current?.scrollTo({ x: right + MARGIN - width });
    const place = rowPlaces.current.get(rowId ?? "");
    if (!place || height === 0) return;
    if (place.y - MARGIN < y) down.current?.scrollTo({ y: Math.max(0, place.y - MARGIN) });
    else if (place.y + place.height + MARGIN > y + height) {
      down.current?.scrollTo({ y: place.y + place.height + MARGIN - height });
    }
  }, [widths, column, rowId]);

  useEffect(() => {
    const timer = setTimeout(reveal, 60);
    return () => clearTimeout(timer);
  }, [reveal]);

  return (
    <ScrollView
      ref={down}
      style={styles.fill}
      keyboardShouldPersistTaps="always"
      onLayout={({ nativeEvent }) => {
        view.current.height = nativeEvent.layout.height;
        view.current.width = nativeEvent.layout.width;
        reveal();
      }}
      onScroll={({ nativeEvent }) => {
        view.current.y = nativeEvent.contentOffset.y;
      }}
      scrollEventThrottle={32}
    >
      <ScrollView
        ref={across}
        horizontal
        keyboardShouldPersistTaps="always"
        contentContainerStyle={styles.across}
        onScroll={({ nativeEvent }) => {
          view.current.x = nativeEvent.contentOffset.x;
        }}
        scrollEventThrottle={32}
      >
        <View style={[styles.table, { borderColor: T.border }]}>
          {table.rows.map((item, i) => (
            <View
              key={item.id}
              onLayout={({ nativeEvent: { layout } }) =>
                rowPlaces.current.set(item.id, { y: layout.y, height: layout.height })
              }
            >
              <GridRow
                row={item}
                index={i}
                words={words[i]}
                widths={widths}
                aligns={table.columns}
                chosen={i === row ? column : null}
                tinted={part === "row" && i === row}
                tintedColumn={part === "column" ? column : null}
                onChoose={onChoose}
              />
            </View>
          ))}
        </View>
      </ScrollView>
    </ScrollView>
  );
}

function GridRow({
  row,
  index,
  words,
  widths,
  aligns,
  chosen,
  tinted,
  tintedColumn,
  onChoose,
}: {
  row: Row;
  index: number;
  words: Inline[][];
  widths: number[];
  aligns: Table["columns"];
  chosen: number | null;
  tinted: boolean;
  tintedColumn: number | null;
  onChoose: (spot: Spot) => void;
}) {
  const T = useTheme();
  const fills = useFills();
  const edge = { borderColor: T.border };
  return (
    <View style={[styles.row, index > 0 && [styles.rowEdge, edge]]}>
      {aligns.map(({ id, align }, column) => (
        <Touch
          key={id}
          feedback="none"
          onPress={() => onChoose({ row: index, column })}
          accessibilityLabel={`${index === 0 ? "Head" : `Row ${index}`}, column ${column + 1}, ${
            plainText(words[column] ?? []) || "empty"
          }`}
          accessibilityState={{ selected: chosen === column }}
          testID={`cell-${index}-${column}`}
          style={[
            styles.cell,
            { width: widths[column] },
            column > 0 && [styles.cellEdge, edge],
            index === 0 && { backgroundColor: fills.group },
            (tinted || tintedColumn === column) && { backgroundColor: withAlpha(T.accent, TINT) },
          ]}
        >
          <View pointerEvents="none">
            <RichText
              words={words[column] ?? []}
              variant="subhead"
              style={[{ textAlign: textAlign(align) }, index === 0 && styles.head]}
            />
          </View>
          {chosen === column ? (
            <View pointerEvents="none" style={[styles.chosen, { borderColor: T.accentText }]} />
          ) : null}
        </Touch>
      ))}
    </View>
  );
}

const textAlign = (align: Align) => align ?? "left";

const styles = StyleSheet.create({
  fill: { flex: 1 },
  counts: {
    flexDirection: "row",
    justifyContent: "space-between",
    gap: SPACE.lg,
    paddingHorizontal: GUTTER,
    paddingBottom: SPACE.md,
  },
  count: { flexDirection: "row", alignItems: "center", gap: SPACE.sm },
  stepper: { flexDirection: "row", alignItems: "center" },
  number: { minWidth: 32, textAlign: "center" },
  across: { paddingHorizontal: GUTTER, paddingBottom: SPACE.md },
  table: {
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: RADIUS.block,
    borderCurve: "continuous",
    overflow: "hidden",
  },
  row: { flexDirection: "row" },
  rowEdge: { borderTopWidth: StyleSheet.hairlineWidth },
  cell: {
    minHeight: ROW,
    justifyContent: "center",
    paddingHorizontal: CELL_PADDING,
    paddingVertical: SPACE.sm,
  },
  cellEdge: { borderLeftWidth: StyleSheet.hairlineWidth },
  chosen: { ...StyleSheet.absoluteFill, borderWidth: 2 },
  head: { fontWeight: FONT.semibold },
  refused: { gap: SPACE.sm, paddingHorizontal: GUTTER, paddingBottom: SPACE.sm },
  tools: { flexDirection: "row", alignItems: "center", paddingLeft: GUTTER },
  parts: { width: 148 },
  toolRow: { paddingLeft: SPACE.xs },
  tool: { borderRadius: RADIUS.tile, borderCurve: "continuous" },
  field: { paddingHorizontal: GUTTER, paddingTop: SPACE.xs },
  mention: { marginRight: -SPACE.md },
});
