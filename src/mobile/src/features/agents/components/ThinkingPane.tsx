import React, { useState } from "react";
import { ActivityIndicator } from "react-native";
import { Lightbulb } from "phosphor-react-native";
import { AppText } from "@shared/components/AppText";
import { useTheme } from "@shared/hooks/useTheme";
import { AgentPane } from "@features/agents/components/AgentDetailsBlock";
import { formatThinkingDuration, type ThinkingBlockView } from "@features/agents/thinkingBlocks";

// Thinking renders as plain text; bold markers from provider summaries would
// otherwise show as raw asterisks.
function stripBoldMarkers(text: string): string {
  return text.replace(/\*\*/g, "");
}

/**
 * Collapsible reasoning pane above an agent reply. Duration comes from the
 * runtime-stamped elapsed_ms, never client clocks. Auto-collapses once the
 * answer starts unless the user explicitly toggled it.
 */
export function ThinkingPane({
  blocks,
  live,
  answerStarted,
}: {
  blocks: readonly ThinkingBlockView[];
  live: boolean;
  answerStarted: boolean;
}) {
  const T = useTheme();
  const [userToggle, setUserToggle] = useState<boolean | null>(null);

  if (blocks.length === 0) return null;

  const expanded = userToggle ?? !answerStarted;
  const totalMs = blocks.reduce((sum, b) => sum + b.elapsedMs, 0);

  return (
    <AgentPane
      icon={Lightbulb}
      leading={live ? <ActivityIndicator size={16} color={T.textDim} /> : undefined}
      title={live ? "Thinking" : `Thought for ${formatThinkingDuration(totalMs)}`}
      open={expanded}
      onToggle={() => setUserToggle(!expanded)}
    >
      {expanded
        ? blocks.map((block, idx) => (
            <AppText key={block.blockId || idx} variant="callout" tone="secondary">
              {stripBoldMarkers(block.content)}
            </AppText>
          ))
        : null}
    </AgentPane>
  );
}
