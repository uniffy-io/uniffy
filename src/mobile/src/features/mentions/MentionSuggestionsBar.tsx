import React from "react";
import { ScrollView, StyleSheet, View } from "react-native";
import { SearchResultType } from "@uniffy/proto/search/v1/search_pb";
import { ResultMark } from "@features/mentions/ResultMark";
import { resultLabel } from "@features/search/searchResult";
import type { SerializedSearchResult } from "@features/search/searchSerializer";
import { AppText } from "@shared/components/AppText";
import { OFFLINE_TITLE } from "@shared/components/OfflineState";
import { RetryLine } from "@shared/components/RetryLine";
import { SurfaceLevelContext } from "@shared/components/surfaceLevel";
import { Touch } from "@shared/components/Touch";
import { useOffline } from "@shared/hooks/useOffline";
import { useTheme } from "@shared/hooks/useTheme";
import { isBroadcastUrn } from "@shared/mentions/broadcastMentions";
import { perPlatform } from "@theme/platform";
import { SPACE, TOUCH } from "@theme/tokens";

const ROW_HEIGHT = perPlatform(TOUCH);
const ROWS_SHOWN = 4;
const MARK = 28;

function kindOf(item: SerializedSearchResult): string {
  if (isBroadcastUrn(item.urn)) return item.description ?? "";
  // Most rows are people, and a face says that already.
  return item.type === SearchResultType.USER ? "" : resultLabel(item);
}

/** People and content for an `@` word, above the composer. */
export function MentionSuggestionsBar({
  results,
  isLoading,
  failed,
  onRetry,
  onPick,
}: {
  results: SerializedSearchResult[];
  isLoading: boolean;
  failed: boolean;
  onRetry: () => void;
  onPick: (item: SerializedSearchResult) => void;
}) {
  const T = useTheme();
  const offline = useOffline();
  const empty = results.length === 0;
  if (empty && !isLoading && !failed) return null;

  return (
    <View style={[styles.card, { backgroundColor: T.surface }]} accessibilityRole="menu">
      <SurfaceLevelContext.Provider value="card">
        {empty && isLoading ? (
          <View style={styles.row}>
            <AppText variant="subhead" tone="secondary">
              {offline ? OFFLINE_TITLE : "Searching"}
            </AppText>
          </View>
        ) : null}
        {empty ? null : (
          <ScrollView style={styles.list} keyboardShouldPersistTaps="always">
            {results.map((item) => (
              <Touch
                key={item.urn}
                feedback="highlight"
                onPress={() => onPick(item)}
                accessibilityRole="menuitem"
                accessibilityLabel={[item.title, kindOf(item)].filter(Boolean).join(", ")}
                style={styles.row}
              >
                <ResultMark item={item} size={MARK} />
                <AppText numberOfLines={1} style={styles.title}>
                  {item.title}
                </AppText>
                <AppText variant="footnote" tone="secondary" numberOfLines={1} style={styles.kind}>
                  {kindOf(item)}
                </AppText>
              </Touch>
            ))}
          </ScrollView>
        )}
        {failed ? (
          <RetryLine
            text="Suggestions could not be loaded"
            onRetry={onRetry}
            style={styles.failed}
          />
        ) : null}
      </SurfaceLevelContext.Provider>
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    flexShrink: 1,
    marginHorizontal: SPACE.md,
    marginBottom: SPACE.sm,
    borderRadius: 16,
    borderCurve: "continuous",
    overflow: "hidden",
  },
  list: { maxHeight: ROW_HEIGHT * ROWS_SHOWN },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: SPACE.md,
    minHeight: ROW_HEIGHT,
    paddingHorizontal: SPACE.md,
  },
  failed: { paddingHorizontal: SPACE.md },
  title: { flexShrink: 1 },
  kind: { flexShrink: 0, maxWidth: "60%", marginLeft: "auto" },
});
