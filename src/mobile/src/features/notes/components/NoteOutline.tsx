import React, { useState } from "react";
import { StyleSheet, View } from "react-native";
import { CaretDown, CaretUp, ListBullets } from "phosphor-react-native";
import { AppText } from "@shared/components/AppText";
import { SurfaceLevelContext } from "@shared/components/surfaceLevel";
import { Touch } from "@shared/components/Touch";
import { useTheme } from "@shared/hooks/useTheme";
import type { Heading } from "@shared/markdown/markdownTree";
import { perPlatform } from "@theme/platform";
import { GUTTER, RADIUS, SPACE, TOUCH } from "@theme/tokens";

// Headings deeper than this share the deepest indent - past three levels the
// stagger eats the row width on a phone without telling the reader anything.
const MAX_INDENT_LEVEL = 3;
const ICON = 20;

export function NoteOutline({
  headings,
  onJump,
}: {
  headings: Heading[];
  onJump: (headingIndex: number) => void;
}) {
  const T = useTheme();
  const [expanded, setExpanded] = useState(false);

  if (headings.length < 2) return null;

  const topLevel = Math.min(...headings.map((h) => h.level));
  const Caret = expanded ? CaretUp : CaretDown;

  return (
    <View style={[styles.block, { backgroundColor: T.surface }]}>
      <SurfaceLevelContext.Provider value="card">
        <Touch
          feedback="highlight"
          onPress={() => setExpanded((v) => !v)}
          accessibilityLabel={`Outline, ${headings.length} headings`}
          accessibilityState={{ expanded }}
          style={styles.head}
        >
          <ListBullets size={ICON} color={T.textDim} />
          <AppText variant="subhead" weight="semibold">
            Outline
          </AppText>
          <AppText variant="subhead" tone="secondary" style={styles.count}>
            {headings.length} headings
          </AppText>
          <Caret size={16} color={T.textDim} />
        </Touch>

        {expanded ? (
          <View style={styles.list}>
            {headings.map((heading, i) => {
              const depth = Math.min(heading.level - topLevel, MAX_INDENT_LEVEL);
              return (
                <Touch
                  key={`${heading.text}-${i}`}
                  feedback="highlight"
                  onPress={() => onJump(i)}
                  style={[styles.row, { paddingLeft: GUTTER + ICON + SPACE.sm + depth * GUTTER }]}
                >
                  <AppText
                    variant="subhead"
                    tone={depth === 0 ? "primary" : "secondary"}
                    numberOfLines={2}
                  >
                    {heading.text}
                  </AppText>
                </Touch>
              );
            })}
          </View>
        ) : null}
      </SurfaceLevelContext.Provider>
    </View>
  );
}

const styles = StyleSheet.create({
  block: {
    marginHorizontal: GUTTER,
    borderRadius: RADIUS.card.android,
    borderCurve: "continuous",
    overflow: "hidden",
  },
  head: {
    flexDirection: "row",
    alignItems: "center",
    gap: SPACE.sm,
    minHeight: perPlatform(TOUCH),
    paddingHorizontal: GUTTER,
  },
  count: { flex: 1 },
  list: { paddingBottom: SPACE.sm },
  row: { minHeight: perPlatform(TOUCH), justifyContent: "center", paddingRight: GUTTER },
});
