import React from "react";
import { StyleSheet, Text, View } from "react-native";
import { AppText } from "@shared/components/AppText";
import { useFills } from "@shared/components/surfaceLevel";
import { useTheme } from "@shared/hooks/useTheme";
import { codeChunks, sameRuns } from "@shared/markdown/codeChunks";
import type { CodeRun } from "@shared/markdown/codeColors";
import { CopyCodeButton } from "@shared/markdown/CopyCodeButton";
import { SidewaysScroll } from "@shared/markdown/SidewaysScroll";
import { nameOfLanguage, useCodeColors } from "@shared/markdown/useCodeColors";
import { RADIUS, SPACE } from "@theme/tokens";
import { MONO } from "@theme/typography";

// Android gives a tab no width.
const TAB = "    ";

type CodeBlockProps = {
  text: string;
  /** As the writer gave it, such as `ts`. */
  language?: string;
  /** In place of the name of the language. */
  caption?: string;
};

type CodeLinesProps = { runs: readonly CodeRun[] };

const CodeLines = React.memo(
  function CodeLines({ runs }: CodeLinesProps) {
    const T = useTheme();
    return (
      <Text style={[styles.text, { color: T.text }]}>
        {runs.map(({ text, hue }, i) =>
          hue ? (
            <Text key={i} style={{ color: T[hue] }}>
              {text}
            </Text>
          ) : (
            text
          ),
        )}
      </Text>
    );
  },
  (before, after) => sameRuns(before.runs, after.runs),
);

/** Code keeps its lines and scrolls sideways. */
export const CodeBlock = React.memo(function CodeBlock({
  text,
  language = "",
  caption,
}: CodeBlockProps) {
  const fills = useFills();
  const name = caption ?? nameOfLanguage(language);
  const shown = text.replaceAll("\t", TAB);
  const runs = useCodeColors(shown, language);
  const chunks = codeChunks(runs ?? [{ text: shown, hue: null }]);
  const code = (
    <SidewaysScroll behind={fills.group} contentStyle={styles.code}>
      <View>
        {chunks.map((lines, i) => (
          <CodeLines key={i} runs={lines} />
        ))}
      </View>
    </SidewaysScroll>
  );
  return (
    <View style={[styles.block, { backgroundColor: fills.group }]}>
      {name ? (
        <>
          <View style={styles.head}>
            <AppText variant="caption" tone="secondary" numberOfLines={1} style={styles.name}>
              {name}
            </AppText>
            {text ? <CopyCodeButton text={text} /> : null}
          </View>
          {code}
        </>
      ) : (
        <View style={styles.row}>
          <View style={styles.beside}>{code}</View>
          {text ? <CopyCodeButton text={text} /> : null}
        </View>
      )}
    </View>
  );
});

const styles = StyleSheet.create({
  block: {
    borderRadius: RADIUS.block,
    borderCurve: "continuous",
    paddingVertical: SPACE.sm,
    overflow: "hidden",
  },
  head: {
    flexDirection: "row",
    alignItems: "center",
    gap: SPACE.sm,
    paddingLeft: SPACE.md,
    paddingRight: SPACE.sm,
  },
  name: { flex: 1 },
  row: { flexDirection: "row", alignItems: "flex-start", paddingRight: SPACE.sm },
  beside: { flex: 1, minWidth: 0 },
  code: { paddingHorizontal: SPACE.md, paddingVertical: SPACE.xs },
  text: { fontFamily: MONO, fontSize: 14, lineHeight: 20 },
});
