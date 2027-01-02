import React, { useContext, useMemo } from "react";
import { StyleSheet, View } from "react-native";
import { AppText } from "@shared/components/AppText";
import { useFills } from "@shared/components/surfaceLevel";
import { Touch } from "@shared/components/Touch";
import { OutlineContext } from "@shared/markdown/markdownLook";
import { headingsOf } from "@shared/markdown/markdownTree";
import type { Contents } from "@shared/markdown/markdownTree";
import { parseMarkdown } from "@shared/markdown/parseMarkdown";
import { useLiveText } from "@shared/mentions/mentionStore";
import { perPlatform } from "@theme/platform";
import { RADIUS, SPACE, TOUCH } from "@theme/tokens";

const INDENT = SPACE.lg;
const MARKS = { none: "", disc: "\u2022", dash: "-" };

/** The headings of the text at the place the writer chose. */
export function ContentsBlock({ contents }: { contents: Contents }) {
  const fills = useFills();
  const { source, onPressHeading } = useContext(OutlineContext);
  const named = useLiveText(source);
  const headings = useMemo(() => headingsOf(parseMarkdown(named, "space")), [named]);
  const entries = headings
    .map((heading, index) => ({ ...heading, index }))
    .filter(({ level }) => level >= contents.min && level <= contents.max);
  const top = Math.min(...entries.map(({ level }) => level));
  return (
    <View style={[styles.block, { backgroundColor: fills.group }]}>
      {entries.length === 0 ? (
        <AppText variant="subhead" tone="secondary" style={styles.empty}>
          No headings yet
        </AppText>
      ) : (
        entries.map(({ text, level, index }, i) => {
          const mark = contents.bullets === "number" ? `${i + 1}.` : MARKS[contents.bullets];
          return (
            <Touch
              key={index}
              feedback="highlight"
              disabled={!onPressHeading}
              onPress={onPressHeading ? () => onPressHeading(index) : undefined}
              accessibilityRole={onPressHeading ? "link" : undefined}
              style={[styles.entry, { paddingLeft: SPACE.md + (level - top) * INDENT }]}
            >
              {mark ? (
                <AppText variant="subhead" tone="secondary">
                  {mark}
                </AppText>
              ) : null}
              <AppText
                variant="subhead"
                tone={onPressHeading ? "accent" : "primary"}
                style={styles.text}
              >
                {text}
              </AppText>
            </Touch>
          );
        })
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  block: {
    borderRadius: RADIUS.block,
    borderCurve: "continuous",
    overflow: "hidden",
    paddingVertical: SPACE.xs,
  },
  empty: { padding: SPACE.md },
  entry: {
    flexDirection: "row",
    alignItems: "center",
    gap: SPACE.sm,
    minHeight: perPlatform(TOUCH),
    paddingRight: SPACE.md,
    paddingVertical: SPACE.xs,
  },
  text: { flex: 1 },
});
