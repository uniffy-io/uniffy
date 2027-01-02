import React, { useLayoutEffect, useMemo, useRef, useState } from "react";
import { StyleSheet, View, useWindowDimensions } from "react-native";
import { useFills } from "@shared/components/surfaceLevel";
import { useTheme } from "@shared/hooks/useTheme";
import type { Alignment, Block, Inline } from "@shared/markdown/markdownTree";
import { RichText } from "@shared/markdown/RichText";
import { SidewaysScroll } from "@shared/markdown/SidewaysScroll";
import { columnNeeds, columnWidths } from "@shared/markdown/tableLayout";
import { shareLimit } from "@shared/markdown/textsIn";
import { useKept } from "@shared/markdown/useKept";
import { GUTTER, RADIUS, SPACE } from "@theme/tokens";
import { FONT, TYPE } from "@theme/typography";

const CELL_PADDING = 10;

type TableBlockProps = Omit<Extract<Block, { type: "table" }>, "type"> & {
  /** How many cells to draw from the start. */
  limit?: number;
};

export function TableBlock({ rows, alignments, limit = Infinity }: TableBlockProps) {
  const T = useTheme();
  const fills = useFills();
  const window = useWindowDimensions();
  const frame = useRef<View>(null);
  const [room, setRoom] = useState(window.width - 2 * GUTTER);
  const kept = useKept(rows);
  const limits = shareLimit(
    rows.map((row) => row.length),
    limit,
  );

  // Read before the first paint, or the columns would move once.
  useLayoutEffect(() => {
    frame.current?.measure((_x, _y, width) => {
      if (width > 0) setRoom(width);
    });
  }, []);

  const needs = useMemo(
    () => columnNeeds(rows, TYPE.subhead.fontSize * window.fontScale),
    [rows, window.fontScale],
  );
  const widths = useMemo(
    () => columnWidths(needs, room - 2 * StyleSheet.hairlineWidth, 2 * CELL_PADDING),
    [needs, room],
  );
  const edge = { borderColor: T.border };

  return (
    <View
      ref={frame}
      collapsable={false}
      onLayout={(event) => setRoom(event.nativeEvent.layout.width)}
    >
      <SidewaysScroll behind={fills.background}>
        <View style={[styles.table, edge]}>
          {kept.slice(0, limits.length).map(({ key, value }, i) => (
            <TableRow
              key={key}
              cells={value}
              head={i === 0}
              widths={widths}
              alignments={alignments}
            />
          ))}
        </View>
      </SidewaysScroll>
    </View>
  );
}

const TableRow = React.memo(function TableRow({
  cells,
  head,
  widths,
  alignments,
}: {
  cells: Inline[][];
  head: boolean;
  widths: number[];
  alignments: Alignment[];
}) {
  const T = useTheme();
  const fills = useFills();
  const edge = { borderColor: T.border };
  return (
    <View style={[styles.row, head ? { backgroundColor: fills.group } : [styles.rowEdge, edge]]}>
      {cells.map((words, i) => (
        <View key={i} style={[styles.cell, { width: widths[i] }, i > 0 && [styles.cellEdge, edge]]}>
          <RichText
            words={words}
            variant="subhead"
            style={[{ textAlign: alignments[i] }, head && styles.head]}
          />
        </View>
      ))}
    </View>
  );
});

const styles = StyleSheet.create({
  table: {
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: RADIUS.block,
    borderCurve: "continuous",
    overflow: "hidden",
  },
  row: { flexDirection: "row" },
  rowEdge: { borderTopWidth: StyleSheet.hairlineWidth },
  cell: { paddingHorizontal: CELL_PADDING, paddingVertical: SPACE.sm },
  cellEdge: { borderLeftWidth: StyleSheet.hairlineWidth },
  head: { fontWeight: FONT.semibold },
});
