import React, { useCallback, useEffect, useMemo, useState } from "react";
import { StyleSheet, Text, useWindowDimensions, View } from "react-native";
import type { TextLayoutEvent } from "react-native";
import Animated, { FadeOut } from "react-native-reanimated";
import {
  cursorRows,
  lineOf,
  sameRuns,
  sliceRuns,
  type CursorRow,
  type DrawnLine,
  type Run,
  type ShownCursor,
} from "@shared/editor/cursorRows";
import { EDITOR_TEXT } from "@shared/editor/editorText";
import type { Span } from "@shared/editor/looks";
import { carryIndex } from "@shared/realtime/carryIndex";
import {
  NO_CURSORS,
  watchCursors,
  type TextCursors,
  type RemoteCursor,
} from "@shared/realtime/textCursors";
import { useAuth } from "@core/providers/AuthContext";
import { AppText } from "@shared/components/AppText";
import { useTheme } from "@shared/hooks/useTheme";
import { aroundPieces, sourceOf, toShownIndex, type ShownText } from "@shared/mentions/shownText";
import type { DocSession } from "@shared/realtime/docSession";
import { avatarGradient } from "@theme/avatarGradients";
import { withAlpha } from "@theme/colorUtils";
import { inkOn } from "@theme/contrast";
import { DURATION, SPACE } from "@theme/tokens";

const CARET = 2;
const NAME_MS = 2500;
const FILL = { dark: 0.3, light: 0.22 };

/** Android draws text black when its color is "transparent". */
const useNoColor = () => withAlpha(useTheme().text, 0);

/** The same color as the letters of this person on an avatar, as in the web app. */
const colorOf = (name: string) => avatarGradient(name, false)[0];

/** Where the cursors stand in the shown text, which can be older or newer than the document. */
function placeCursors(shown: ShownText, { source, cursors }: TextCursors): ShownCursor[] {
  const now = sourceOf(shown);
  const placeOf = (index: number) => toShownIndex(shown, carryIndex(source, now, index));
  return cursors.map(({ key, name, anchor, head }) => {
    const [from, to] = [placeOf(anchor), placeOf(head)];
    const { start, end } = aroundPieces(shown, {
      start: Math.min(from, to),
      end: Math.max(from, to),
    });
    const isForward = from <= to;
    return {
      key,
      color: colorOf(name),
      anchor: isForward ? start : end,
      head: isForward ? end : start,
    };
  });
}

/**
 * Shows where the others write, as a layer over the input. A text field tells no place of a letter,
 * and its own text cannot be styled for that, since Android then takes the word away from the
 * keyboard. So the layer sets the same text once more, without color, and lets the phone measure it.
 */
export function RemoteCursors({
  session,
  shown,
  spans,
}: {
  session: DocSession;
  shown: ShownText;
  spans: readonly Span[];
}) {
  const T = useTheme();
  const readerId = useAuth().user?.id;
  const [found, setFound] = useState<TextCursors>(NO_CURSORS);
  useEffect(() => watchCursors(session, readerId, setFound), [session, readerId]);

  const rows = useMemo(
    () =>
      found.cursors.length > 0 ? cursorRows(shown.text, spans, placeCursors(shown, found)) : [],
    [shown, spans, found],
  );
  if (rows.length === 0) return null;

  const people = new Map(found.cursors.map((cursor) => [cursor.key, cursor]));
  return (
    <View
      style={styles.layer}
      pointerEvents="none"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    >
      {rows.map((row, i) =>
        row.cursors.length > 0 ? (
          <CursorLine key={i} row={row} people={people} />
        ) : (
          <RowText key={i} runs={row.runs} alpha={T.isDark ? FILL.dark : FILL.light} />
        ),
      )}
    </View>
  );
}

/** A line with the cursors in it. They wait for the phone to tell how it broke the line. */
function CursorLine({
  row: { runs, cursors },
  people,
}: {
  row: CursorRow;
  people: ReadonlyMap<string, RemoteCursor>;
}) {
  const T = useTheme();
  const [lines, setLines] = useState<readonly DrawnLine[]>([]);
  const onLines = useCallback((event: TextLayoutEvent) => setLines(event.nativeEvent.lines), []);
  const places = cursors.map(({ key, at }) => ({ key, at, ...lineOf(lines, at) }));
  return (
    <View>
      <RowText runs={runs} alpha={T.isDark ? FILL.dark : FILL.light} onLines={onLines} />
      {lines.length === 0
        ? null
        : places.map(({ key, at, line, from }, i) => {
            const person = people.get(key);
            return person ? (
              <Caret
                key={key}
                name={person.name}
                movedAt={person.movedAt}
                drawn={lines[line]}
                before={sliceRuns(runs, from, at)}
                // Names of two people on one line would cover each other.
                isNameBelow={places.findIndex((place) => place.line === line) < i}
              />
            ) : null;
          })}
    </View>
  );
}

const RowText = React.memo(
  function RowText({
    runs,
    alpha,
    onLines,
  }: {
    runs: readonly Run[];
    alpha: number;
    onLines?: (event: TextLayoutEvent) => void;
  }) {
    const color = useNoColor();
    return (
      <Text style={[styles.text, { color }]} onTextLayout={onLines}>
        {runs.map(({ text, look, fill }, i) => (
          <Text key={i} style={[look, fill ? { backgroundColor: withAlpha(fill, alpha) } : null]}>
            {text}
          </Text>
        ))}
      </Text>
    );
  },
  (a, b) => a.alpha === b.alpha && a.onLines === b.onLines && sameRuns(a.runs, b.runs),
);

/** The text in front of the cursor pushes it to its place. */
function Caret({
  name,
  movedAt,
  drawn,
  before,
  isNameBelow,
}: {
  name: string;
  movedAt: number;
  drawn: DrawnLine;
  before: readonly Run[];
  isNameBelow: boolean;
}) {
  const { width } = useWindowDimensions();
  const noColor = useNoColor();
  const isNamed = useRecent(movedAt);
  const color = colorOf(name);
  const letters = before.reduce((sum, { text }) => sum + text.length, 0);
  const isInRightHalf = (drawn.width * letters) / Math.max(1, drawn.text.length) > width / 2;
  return (
    <View style={[styles.line, { top: drawn.y, height: drawn.height, width: width * 2 }]}>
      {letters > 0 ? (
        <Text style={[styles.text, { color: noColor }]} numberOfLines={1}>
          {before.map(({ text, look }, i) => (
            <Text key={i} style={look}>
              {/* A space at the end of a text can count as nothing. */}
              {text.replaceAll(" ", "\u00A0")}
            </Text>
          ))}
        </Text>
      ) : null}
      <View style={[styles.caret, { backgroundColor: color }]}>
        {isNamed ? (
          <Animated.View
            exiting={FadeOut.duration(DURATION.base)}
            style={[
              styles.name,
              { backgroundColor: color },
              isNameBelow ? { top: drawn.height } : { bottom: drawn.height },
              isInRightHalf ? styles.nameToLeft : styles.nameToRight,
            ]}
          >
            <AppText variant="micro" numberOfLines={1} style={{ color: inkOn(color) }}>
              {name}
            </AppText>
          </Animated.View>
        ) : null}
      </View>
    </View>
  );
}

function useRecent(at: number): boolean {
  const [endedAt, setEndedAt] = useState(() => (Date.now() - at > NAME_MS ? at : 0));
  useEffect(() => {
    const timer = setTimeout(() => setEndedAt(at), Math.max(0, at + NAME_MS - Date.now()));
    return () => clearTimeout(timer);
  }, [at]);
  return endedAt !== at;
}

const styles = StyleSheet.create({
  layer: { position: "absolute", top: 0, left: 0, right: 0 },
  text: EDITOR_TEXT,
  line: { position: "absolute", left: 0, flexDirection: "row" },
  // A row, so that the name is as wide as it needs to be.
  caret: { width: CARET, marginLeft: -CARET / 2, borderRadius: CARET / 2, flexDirection: "row" },
  name: {
    position: "absolute",
    maxWidth: 180,
    paddingHorizontal: SPACE.sm,
    paddingVertical: SPACE.xxs,
    borderRadius: SPACE.sm,
  },
  nameToRight: { left: 0, borderBottomLeftRadius: SPACE.xxs },
  nameToLeft: { right: 0, borderBottomRightRadius: SPACE.xxs },
});
