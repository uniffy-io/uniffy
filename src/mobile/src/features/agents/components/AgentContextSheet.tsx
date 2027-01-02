import React from "react";
import { Alert, StyleSheet, View } from "react-native";
import { AppText } from "@shared/components/AppText";
import { BottomSheet } from "@shared/components/BottomSheet";
import { Button } from "@shared/components/Button";
import { ErrorState } from "@shared/components/ErrorState";
import { ListGroup } from "@shared/components/ListGroup";
import { ListRow } from "@shared/components/ListRow";
import { LoadingState } from "@shared/components/LoadingState";
import { SheetHeader } from "@shared/components/SheetHeader";
import { useFills } from "@shared/components/surfaceLevel";
import { useTheme } from "@shared/hooks/useTheme";
import { GUTTER, SPACE } from "@theme/tokens";
import {
  useChannelAgentContext,
  useCompactAgentContext,
  useResetAgentContext,
} from "@features/agents/useChannelAgentContext";

function formatTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return String(n);
}

// Compaction rolls history down to this share of the window, and the backend
// refuses to run on a conversation this short - both mirror the runtime.
const COMPACTION_TARGET_RATIO = 0.4;
const MIN_COMPACTABLE_MESSAGES = 5;

export function AgentContextSheet({
  visible,
  channelId,
  agentId,
  agentName,
  canMutate = true,
  onClose,
}: {
  visible: boolean;
  channelId: string;
  agentId: string;
  agentName?: string;
  /** Compact and reset are moderation actions; without them the sheet is read-only. */
  canMutate?: boolean;
  onClose: () => void;
}) {
  const statsQuery = useChannelAgentContext(channelId, agentId, visible);
  const compact = useCompactAgentContext(channelId, agentId);
  const reset = useResetAgentContext(channelId, agentId);
  const stats = statsQuery.data;

  const canCompact = (stats?.activeMessages ?? 0) > MIN_COMPACTABLE_MESSAGES;
  const freeableTokens = stats
    ? Math.max(
        0,
        stats.activeTokens - Math.round(stats.contextWindowTokens * COMPACTION_TARGET_RATIO),
      )
    : 0;

  const confirmReset = () => {
    Alert.alert(
      "Reset conversation context",
      "The agent forgets everything before this point. This cannot be undone.",
      [
        { text: "Cancel", style: "cancel" },
        { text: "Reset context", style: "destructive", onPress: () => reset.mutate() },
      ],
    );
  };

  return (
    <BottomSheet visible={visible} onClose={onClose}>
      <SheetHeader title="Context usage" subtitle={agentName} />

      {statsQuery.isError ? (
        <ErrorState onRetry={() => void statsQuery.refetch()} retrying={statsQuery.isFetching} />
      ) : !stats ? (
        <LoadingState rows={3} leading="none" />
      ) : stats.contextWindowTokens === 0 ? (
        <AppText variant="callout" tone="secondary" style={styles.notice}>
          No model configured for this agent yet.
        </AppText>
      ) : (
        <View style={styles.content}>
          <View style={styles.usage}>
            <View style={styles.numbers}>
              <AppText variant="title1">{stats.usedPercent}%</AppText>
              <AppText variant="subhead" tone="secondary">
                {formatTokens(stats.activeTokens)} of {formatTokens(stats.tokenBudget)} tokens
              </AppText>
            </View>
            <Meter percent={stats.usedPercent} />
            <AppText variant="footnote" tone="secondary">
              {stats.tokensUntilCompaction > 0
                ? `${formatTokens(stats.tokensUntilCompaction)} tokens until older messages are summarized.`
                : "The next message summarizes the older ones."}
            </AppText>
          </View>

          <ListGroup>
            <ListRow title="Context window" value={formatTokens(stats.contextWindowTokens)} />
            <ListRow
              title="Active messages"
              value={`${stats.activeMessages} of ${stats.totalMessages}`}
            />
            {stats.compactedMessages > 0 ? (
              <ListRow
                title="Summarized"
                value={`${stats.compactedMessages} in ${stats.summaryCount} ${stats.summaryCount === 1 ? "summary" : "summaries"}`}
              />
            ) : null}
            {stats.lastInputTokens > 0 || stats.lastOutputTokens > 0 ? (
              <ListRow
                title="Last turn"
                value={`${formatTokens(stats.lastInputTokens)} in, ${formatTokens(stats.lastOutputTokens)} out${stats.lastCacheReadTokens > 0 ? `, ${formatTokens(stats.lastCacheReadTokens)} cached` : ""}`}
              />
            ) : null}
            {stats.wasReset ? <ListRow title="Conversation was reset" /> : null}
          </ListGroup>

          {canMutate ? (
            <View style={styles.actions}>
              <Button
                full
                kind="secondary"
                label={
                  !canCompact
                    ? "Nothing to summarize yet"
                    : freeableTokens > 0
                      ? `Summarize now, frees about ${formatTokens(freeableTokens)}`
                      : "Summarize now"
                }
                busy={compact.isPending}
                disabled={!canCompact}
                onPress={() => compact.mutate()}
              />
              <Button
                full
                kind="plain"
                label="Reset conversation"
                busy={reset.isPending}
                onPress={confirmReset}
              />
            </View>
          ) : null}
        </View>
      )}
    </BottomSheet>
  );
}

function Meter({ percent }: { percent: number }) {
  const T = useTheme();
  const { control } = useFills();
  const fill = percent >= 90 ? T.red : percent >= 70 ? T.yellow : T.green;
  return (
    <View style={[styles.track, { backgroundColor: control }]}>
      <View
        style={[
          styles.fill,
          { backgroundColor: fill, width: `${Math.min(100, Math.max(percent, 2))}%` },
        ]}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  content: { gap: SPACE.xl, paddingBottom: SPACE.sm },
  notice: { paddingHorizontal: GUTTER, paddingVertical: SPACE.lg },
  usage: { paddingHorizontal: GUTTER, gap: SPACE.sm },
  numbers: { flexDirection: "row", alignItems: "baseline", gap: SPACE.sm },
  track: { height: 8, borderRadius: 4, overflow: "hidden" },
  fill: { height: 8, borderRadius: 4 },
  actions: { paddingHorizontal: GUTTER, gap: SPACE.xs },
});
