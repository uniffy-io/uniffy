import React, {
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { ActivityIndicator, StyleSheet } from "react-native";
import type { ViewStyle } from "react-native";
import { FootnoteScope } from "@shared/markdown/FootnoteJumps";
import { MarkdownBlocks } from "@shared/markdown/MarkdownBlocks";
import type { DrawnBox } from "@shared/markdown/boxes";
import { MarkdownLookContext, OutlineContext, TickContext } from "@shared/markdown/markdownLook";
import type { Density } from "@shared/markdown/markdownLook";
import { headingOf } from "@shared/markdown/markdownTree";
import { useDrawnPart } from "@shared/markdown/useDrawnPart";
import { useKept } from "@shared/markdown/useKept";
import { markBlocks, type WordMark } from "@shared/markdown/wordMarks";
import { WordToolsScope, type WordTools } from "@shared/markdown/wordTools";
import { useTheme } from "@shared/hooks/useTheme";
import type { MentionPlace } from "@shared/mentions/mentionLooks";
import { SPACE } from "@theme/tokens";

// Fast enough to read along, slow enough to leave the phone time between two steps.
const BEAT_MS = 120;

/** A text that grows, such as an answer that is still coming, moves on at a steady beat. */
function useSteadyText(text: string): string {
  const [shown, setShown] = useState(text);
  const lastBeat = useRef(0);
  const grows = shown.length > 0 && text.length > shown.length && text.startsWith(shown);
  if (text !== shown && !grows) setShown(text);
  useEffect(() => {
    if (!grows) return;
    const timer = setTimeout(
      () => {
        lastBeat.current = Date.now();
        setShown(text);
      },
      Math.max(0, lastBeat.current + BEAT_MS - Date.now()),
    );
    return () => clearTimeout(timer);
  }, [grows, text]);
  return grows ? shown : text;
}

const NO_MARKS: readonly WordMark[] = [];

export type DrawnMarkdown = {
  /** Draws what is still missing of a long text, so the places of all headings get reported. */
  drawAll: () => void;
};

type MarkdownRendererProps = {
  ref?: React.Ref<DrawnMarkdown>;
  content: string;
  density?: Density;
  /** Lets a mention that stands alone be a card, as the reader chose for this kind of text. */
  place?: MentionPlace;
  /** On every block, for a page whose scroll view holds the blocks themselves. */
  blockStyle?: ViewStyle;
  /** Reports where each heading starts within the parent, in the order of `headingsOf`. */
  onHeadingLayout?: (headingIndex: number, y: number) => void;
  /** A tap on a box. Without it the boxes only show. */
  onTick?: (box: DrawnBox) => void;
  /** Words that have a comment. */
  marks?: readonly WordMark[];
  /** What the page offers on words and marks. */
  tools?: WordTools;
  /** A tap on a line of a contents block. */
  onPressHeading?: (headingIndex: number) => void;
  /**
   * Reports the widest line of a text that is one paragraph, so a bubble can hug its words. Every
   * other text stays silent and takes the width it is offered.
   */
  onMeasureWidth?: (maxLineWidth: number) => void;
  /**
   * Called when the text is drawn to its end. With it a long text comes in steps, so what stands
   * below has to wait for this.
   */
  onWhole?: () => void;
};

/** A Markdown text as blocks, straight into the parent. */
export const MarkdownRenderer = React.memo(function MarkdownRenderer({
  ref,
  content,
  density = "page",
  place,
  blockStyle,
  onHeadingLayout,
  onTick,
  marks = NO_MARKS,
  tools,
  onPressHeading,
  onMeasureWidth,
  onWhole,
}: MarkdownRendererProps) {
  const T = useTheme();
  const text = useSteadyText(content);
  const { blocks, limit, isWhole, drawAll } = useDrawnPart(
    text,
    density === "message" ? "line" : "space",
    onWhole,
  );
  useImperativeHandle(ref, () => ({ drawAll: () => drawAll() }), [drawAll]);
  const marked = useMemo(() => markBlocks(blocks, marks), [blocks, marks]);
  const kept = useKept(marked);
  const look = useMemo(() => ({ density, quoted: false, place }), [density, place]);
  const outline = useMemo(() => ({ source: text, onPressHeading }), [text, onPressHeading]);

  // A change of the text may not draw every list again.
  const newest = useRef({ text, onTick });
  useLayoutEffect(() => {
    newest.current = { text, onTick };
  });
  const canTick = onTick !== undefined;
  const tick = useMemo(
    () =>
      canTick
        ? (index: number, checked: boolean) =>
            newest.current.onTick?.({ source: newest.current.text, index, checked })
        : null,
    [canTick],
  );

  // Places belong to the key of a heading, since a new one above it changes its number.
  const places = useRef(new Map<number, number>());
  const headings = useRef<number[]>([]);
  useLayoutEffect(() => {
    headings.current = kept.filter(({ value }) => headingOf(value)).map(({ key }) => key);
    headings.current.forEach((key, index) => {
      const y = places.current.get(key);
      if (y !== undefined) onHeadingLayout?.(index, y);
    });
  }, [kept, onHeadingLayout]);
  const placeHeading = useCallback(
    (key: number, y: number) => {
      places.current.set(key, y);
      const index = headings.current.indexOf(key);
      if (index >= 0) onHeadingLayout?.(index, y);
    },
    [onHeadingLayout],
  );

  const alone = blocks.length === 1 && blocks[0].type === "paragraph";
  return (
    <MarkdownLookContext.Provider value={look}>
      <OutlineContext.Provider value={outline}>
        <TickContext.Provider value={tick}>
          <WordToolsScope tools={tools}>
            <FootnoteScope drawAll={drawAll}>
              <MarkdownBlocks
                blocks={kept}
                limit={limit}
                style={blockStyle}
                onHeadingLayout={onHeadingLayout ? placeHeading : undefined}
                onWidth={alone ? onMeasureWidth : undefined}
              />
            </FootnoteScope>
            {isWhole ? null : (
              <ActivityIndicator
                color={T.textDim}
                accessibilityLabel="Loading the rest"
                style={styles.rest}
              />
            )}
          </WordToolsScope>
        </TickContext.Provider>
      </OutlineContext.Provider>
    </MarkdownLookContext.Provider>
  );
});

const styles = StyleSheet.create({
  rest: { marginVertical: SPACE.xl },
});
