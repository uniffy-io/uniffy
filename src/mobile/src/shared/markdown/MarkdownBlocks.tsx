import React, { useContext, useMemo } from "react";
import { StyleSheet, View, useWindowDimensions } from "react-native";
import type { ViewStyle } from "react-native";
import { Check } from "phosphor-react-native";
import { AppText } from "@shared/components/AppText";
import { Touch } from "@shared/components/Touch";
import { useTheme } from "@shared/hooks/useTheme";
import { boxesIn } from "@shared/markdown/boxes";
import { CodeBlock } from "@shared/markdown/CodeBlock";
import { ContentsBlock } from "@shared/markdown/ContentsBlock";
import { FootnoteRow } from "@shared/markdown/FootnoteJumps";
import { FormulaBlock } from "@shared/markdown/FormulaBlock";
import {
  MarkdownLookContext,
  READING_LINE_HEIGHT,
  TickContext,
  useMarkdownLook,
} from "@shared/markdown/markdownLook";
import type { Density } from "@shared/markdown/markdownLook";
import type { Block, ListItem } from "@shared/markdown/markdownTree";
import { plainText } from "@shared/markdown/markdownTree";
import { MediaBlock } from "@shared/markdown/MediaBlock";
import { Paragraph } from "@shared/markdown/Paragraph";
import { RichText } from "@shared/markdown/RichText";
import { TableBlock } from "@shared/markdown/TableBlock";
import { shareLimit, textsIn, textsInHolder } from "@shared/markdown/textsIn";
import { useKept } from "@shared/markdown/useKept";
import type { Kept } from "@shared/markdown/useKept";
import { SPACE } from "@theme/tokens";
import { FONT } from "@theme/typography";
import type { TypeVariant } from "@theme/typography";

const CHECKBOX = 20;
// Makes the target of a box as large as a finger. Android gives a `hitSlop` no place outside of
// the parent.
const AROUND_BOX = -SPACE.md;
// A finger needs more room between two boxes than the eye does.
const BETWEEN_BOXES = SPACE.lg;
const BULLET = 5;
const MARKER_GAP = SPACE.sm;
const DIGIT = 9;
// A phone has no width for more steps. Deeper levels stay below each other.
const INDENTED_LEVELS = 5;

const HEADINGS: readonly TypeVariant[] = [
  "title2",
  "title3",
  "headline",
  "callout",
  "subhead",
  "footnote",
];
const SPACE_ABOVE_HEADING = [SPACE.xxl, SPACE.xxl, SPACE.xl, SPACE.lg, SPACE.lg, SPACE.lg];

function spaceAbove(block: Block, previous: Block | undefined, density: Density, tight: boolean) {
  if (!previous) return 0;
  const page = density === "page";
  if (block.type === "heading") return page ? SPACE_ABOVE_HEADING[block.level - 1] : SPACE.md;
  if (block.type === "rule" || previous.type === "rule") return page ? SPACE.lg : SPACE.md;
  if (previous.type === "heading") return page ? SPACE.sm : SPACE.xs;
  if (tight) return SPACE.xs;
  if (block.type === "list" && previous.type === "paragraph") return page ? SPACE.sm : SPACE.xs;
  return page ? SPACE.md : SPACE.sm;
}

const hasBoxes = (block: Block) =>
  block.type === "list" && block.items.some(({ checked }) => checked !== null);

/** The number of the first box in each part. A part without one gets 0, so it stays the same. */
function firstBoxes(counts: readonly number[], from: number): number[] {
  let next = from;
  return counts.map((count) => {
    const first = count > 0 ? next : 0;
    next += count;
    return first;
  });
}

type MarkdownBlocksProps = {
  blocks: readonly Kept<Block>[];
  /** How many texts to draw from the start, see `textsIn`. */
  limit?: number;
  /** The number of the first box in these blocks among all boxes of the text. */
  firstBox?: number;
  /** Parts of a list item without an empty line between them. */
  tight?: boolean;
  /** How many lists are around these blocks. */
  level?: number;
  style?: ViewStyle;
  /** Reports where a heading starts within the parent, by the key it keeps. */
  onHeadingLayout?: (key: number, y: number) => void;
  /** For a text of one paragraph only, see `MarkdownRenderer`. */
  onWidth?: (widestLine: number) => void;
};

export function MarkdownBlocks({
  blocks,
  limit = Infinity,
  firstBox = 0,
  tight = false,
  level = 0,
  style,
  onHeadingLayout,
  onWidth,
}: MarkdownBlocksProps) {
  const { density } = useMarkdownLook();
  const canTick = useContext(TickContext) !== null;
  const limits = shareLimit(
    blocks.map(({ value }) => textsIn(value)),
    limit,
  );
  const boxes = firstBoxes(
    blocks.map(({ value }) => boxesIn(value)),
    firstBox,
  );
  const spaceAt = (i: number) => {
    const { value } = blocks[i];
    const space = spaceAbove(value, blocks[i - 1]?.value, density, tight);
    return i > 0 && level > 0 && canTick && hasBoxes(value)
      ? Math.max(space, BETWEEN_BOXES)
      : space;
  };
  return limits.map((own, i) => {
    const { key, value } = blocks[i];
    return (
      <MarkdownBlock
        key={key}
        id={key}
        block={value}
        limit={own}
        level={level}
        firstBox={boxes[i]}
        space={spaceAt(i)}
        style={style}
        onHeadingLayout={value.type === "heading" ? onHeadingLayout : undefined}
        onWidth={onWidth}
      />
    );
  });
}

type BlockContentProps = {
  block: Block;
  limit: number;
  level: number;
  firstBox: number;
  onWidth?: (widestLine: number) => void;
};

type MarkdownBlockProps = BlockContentProps & {
  id: number;
  space: number;
  style?: ViewStyle;
  onHeadingLayout?: (key: number, y: number) => void;
};

const MarkdownBlock = React.memo(function MarkdownBlock({
  id,
  space,
  style,
  onHeadingLayout,
  ...content
}: MarkdownBlockProps) {
  return (
    <View
      style={[{ marginTop: space }, style]}
      onLayout={
        onHeadingLayout ? (event) => onHeadingLayout(id, event.nativeEvent.layout.y) : undefined
      }
    >
      <BlockContent {...content} />
    </View>
  );
});

function BlockContent({ block, limit, level, firstBox, onWidth }: BlockContentProps) {
  const T = useTheme();
  switch (block.type) {
    case "paragraph":
      return <Paragraph block={block} inList={level > 0} onWidth={onWidth} />;
    case "heading":
      return (
        <RichText
          words={block.children}
          variant={HEADINGS[block.level - 1]}
          style={block.level > 3 && styles.smallHeading}
          accessibilityRole="header"
        />
      );
    case "list":
      return <ListBlock list={block} limit={limit} level={level} firstBox={firstBox} />;
    case "quote":
      return <QuoteBlock blocks={block.children} limit={limit} level={level} firstBox={firstBox} />;
    case "code":
      return <CodeBlock text={block.text} language={block.language} />;
    case "math":
      return <FormulaBlock text={block.text} />;
    case "table":
      return <TableBlock rows={block.rows} alignments={block.alignments} limit={limit} />;
    case "media":
      return <MediaBlock media={block.media} />;
    case "contents":
      return <ContentsBlock contents={block.contents} />;
    case "footnotes":
      return <Footnotes notes={block.notes} limit={limit} firstBox={firstBox} />;
    case "rule":
      return <View style={[styles.rule, { backgroundColor: T.border }]} />;
    case "space":
      return <View style={styles.space} />;
  }
}

function QuoteBlock({
  blocks,
  limit,
  level,
  firstBox,
}: {
  blocks: readonly Block[];
  limit: number;
  level: number;
  firstBox: number;
}) {
  const T = useTheme();
  const { density } = useMarkdownLook();
  const look = useMemo(() => ({ density, quoted: true }), [density]);
  const kept = useKept(blocks);
  return (
    <View style={[styles.quote, { borderLeftColor: T.outline }]}>
      <MarkdownLookContext.Provider value={look}>
        <MarkdownBlocks blocks={kept} limit={limit} level={level} firstBox={firstBox} />
      </MarkdownLookContext.Provider>
    </View>
  );
}

const boxesOfItem = ({ checked, children }: ListItem) =>
  children.reduce((sum, block) => sum + boxesIn(block), checked === null ? 0 : 1);

function ListBlock({
  list,
  limit,
  level,
  firstBox,
}: {
  list: Extract<Block, { type: "list" }>;
  limit: number;
  level: number;
  firstBox: number;
}) {
  const { fontScale } = useWindowDimensions();
  const canTick = useContext(TickContext) !== null;
  const kept = useKept(list.items);
  const limits = shareLimit(
    kept.map(({ value }) => textsInHolder(value)),
    limit,
  );
  const boxes = firstBoxes(
    kept.map(({ value }) => boxesOfItem(value)),
    firstBox,
  );
  const { start } = list;
  // Every number of a list gets the room of its longest one.
  const digits = start === null ? 0 : String(start + list.items.length - 1).length + 1;
  const marker = Math.max(CHECKBOX, digits * DIGIT * fontScale);
  const isTicked = canTick && hasBoxes(list);
  const indent = level === 0 ? 0 : level < INDENTED_LEVELS ? MARKER_GAP : marker + MARKER_GAP;
  return (
    <View
      style={{
        marginLeft: -indent,
        gap: isTicked ? BETWEEN_BOXES : list.loose ? SPACE.sm : SPACE.xs,
      }}
    >
      {limits.map((own, i) => (
        <Item
          key={kept[i].key}
          item={kept[i].value}
          number={start === null ? null : start + i}
          marker={marker}
          limit={own}
          level={level}
          firstBox={boxes[i]}
        />
      ))}
    </View>
  );
}

const Item = React.memo(function Item({
  item,
  number,
  marker,
  limit,
  level,
  firstBox,
}: {
  item: ListItem;
  number: number | null;
  marker: number;
  limit: number;
  level: number;
  firstBox: number;
}) {
  const canTick = useContext(TickContext) !== null;
  const [first, ...rest] = item.children;
  const below = canTick && rest[0] && hasBoxes(rest[0]) ? BETWEEN_BOXES : SPACE.xs;
  const done = item.checked === true && first?.type === "paragraph";
  return (
    <View style={styles.item}>
      <View style={[styles.marker, { width: marker }]}>
        <Marker item={item} number={number} level={level} box={firstBox} />
      </View>
      <View style={styles.itemText}>
        {done ? (
          <>
            <DoneText block={first} />
            {rest.length > 0 && limit > 1 ? (
              <View style={{ marginTop: below }}>
                <ItemBlocks
                  item={item}
                  limit={limit - 1}
                  level={level}
                  from={1}
                  firstBox={firstBox}
                />
              </View>
            ) : null}
          </>
        ) : (
          <ItemBlocks item={item} limit={limit} level={level} from={0} firstBox={firstBox} />
        )}
      </View>
    </View>
  );
});

function ItemBlocks({
  item,
  limit,
  level,
  from,
  firstBox,
}: {
  item: ListItem;
  limit: number;
  level: number;
  from: number;
  firstBox: number;
}) {
  const blocks = useMemo(() => item.children.slice(from), [item, from]);
  const kept = useKept(blocks);
  // The box of the item itself comes first.
  const next = item.checked === null ? firstBox : firstBox + 1;
  return (
    <MarkdownBlocks
      blocks={kept}
      limit={limit}
      tight={!item.loose}
      level={level + 1}
      firstBox={next}
    />
  );
}

function DoneText({ block }: { block: Extract<Block, { type: "paragraph" }> }) {
  const T = useTheme();
  return <Paragraph block={block} inList style={[styles.done, { color: T.textDim }]} />;
}

function Marker({
  item,
  number,
  level,
  box,
}: {
  item: ListItem;
  number: number | null;
  level: number;
  box: number;
}) {
  const T = useTheme();
  const { density } = useMarkdownLook();
  const { checked } = item;
  const numbered = checked === null && number !== null;
  return (
    <>
      {/* A line of text, since only the system knows how high one is in a large text size. */}
      <AppText
        tone="secondary"
        numberOfLines={1}
        style={[styles.number, { lineHeight: READING_LINE_HEIGHT[density] }]}
      >
        {numbered ? `${number}.` : " "}
      </AppText>
      {numbered ? null : (
        <View style={styles.mark}>
          {checked === null ? (
            <View
              style={[
                styles.bullet,
                level % 3 === 1
                  ? { borderWidth: 1, borderColor: T.textDim }
                  : { backgroundColor: T.textDim },
                level % 3 === 2 && styles.square,
              ]}
            />
          ) : (
            <Box item={item} checked={checked} index={box} />
          )}
        </View>
      )}
    </>
  );
}

function Box({ item, checked, index }: { item: ListItem; checked: boolean; index: number }) {
  const T = useTheme();
  const tick = useContext(TickContext);
  const [first] = item.children;
  const drawing = (
    <View
      style={[
        styles.checkbox,
        checked ? { backgroundColor: T.accent, borderColor: T.accent } : { borderColor: T.outline },
      ]}
    >
      {checked ? <Check size={14} color={T.onAccent} weight="bold" /> : null}
    </View>
  );
  const spoken = {
    accessibilityRole: "checkbox",
    accessibilityLabel: first?.type === "paragraph" ? plainText(first.children) : undefined,
    accessibilityState: { checked, disabled: !tick },
  } as const;
  if (!tick) {
    return (
      <View accessible {...spoken}>
        {drawing}
      </View>
    );
  }
  return (
    <Touch
      {...spoken}
      onPress={() => tick(index, checked)}
      borderless
      rippleRadius={CHECKBOX}
      style={styles.boxTarget}
    >
      {drawing}
    </Touch>
  );
}

function Footnotes({
  notes,
  limit,
  firstBox,
}: {
  notes: Extract<Block, { type: "footnotes" }>["notes"];
  limit: number;
  firstBox: number;
}) {
  const T = useTheme();
  const { density } = useMarkdownLook();
  const look = useMemo(() => ({ density, quoted: true }), [density]);
  const limits = shareLimit(notes.map(textsInHolder), limit);
  const boxes = firstBoxes(
    notes.map(({ children }) => children.reduce((sum, block) => sum + boxesIn(block), 0)),
    firstBox,
  );
  return (
    <View style={[styles.notes, { borderTopColor: T.border }]}>
      <MarkdownLookContext.Provider value={look}>
        {limits.map((own, i) => (
          <Footnote
            key={notes[i].label}
            label={notes[i].label}
            blocks={notes[i].children}
            limit={own}
            firstBox={boxes[i]}
          />
        ))}
      </MarkdownLookContext.Provider>
    </View>
  );
}

function Footnote({
  label,
  blocks,
  limit,
  firstBox,
}: {
  label: string;
  blocks: readonly Block[];
  limit: number;
  firstBox: number;
}) {
  const { density } = useMarkdownLook();
  const kept = useKept(blocks);
  return (
    <FootnoteRow label={label} style={styles.item}>
      <AppText tone="secondary" style={{ lineHeight: READING_LINE_HEIGHT[density] }}>
        [{label}]
      </AppText>
      <View style={styles.itemText}>
        <MarkdownBlocks blocks={kept} limit={limit} firstBox={firstBox} />
      </View>
    </FootnoteRow>
  );
}

const styles = StyleSheet.create({
  smallHeading: { fontWeight: FONT.semibold },
  rule: { height: StyleSheet.hairlineWidth },
  space: { height: SPACE.sm },
  quote: { borderLeftWidth: 3, paddingLeft: SPACE.md },
  item: { flexDirection: "row", gap: MARKER_GAP },
  marker: { alignSelf: "flex-start" },
  mark: { ...StyleSheet.absoluteFill, alignItems: "center", justifyContent: "center" },
  itemText: { flex: 1, minWidth: 0 },
  done: { textDecorationLine: "line-through" },
  // Digits line up at their end, above each other.
  number: { alignSelf: "flex-end" },
  bullet: { width: BULLET, height: BULLET, borderRadius: BULLET / 2 },
  square: { borderRadius: 0 },
  checkbox: {
    width: CHECKBOX,
    height: CHECKBOX,
    borderRadius: 6,
    borderWidth: 1.5,
    alignItems: "center",
    justifyContent: "center",
  },
  boxTarget: {
    position: "absolute",
    top: AROUND_BOX,
    bottom: AROUND_BOX,
    left: AROUND_BOX,
    right: AROUND_BOX,
    alignItems: "center",
    justifyContent: "center",
  },
  notes: {
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingTop: SPACE.md,
    gap: SPACE.xs,
  },
});
