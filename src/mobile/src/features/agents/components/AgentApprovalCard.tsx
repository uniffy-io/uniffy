import React, { useState } from "react";
import { ScrollView, StyleSheet, View } from "react-native";
import { ShieldWarning } from "phosphor-react-native";
import { AppText } from "@shared/components/AppText";
import { Button } from "@shared/components/Button";
import { Touch } from "@shared/components/Touch";
import { useTheme } from "@shared/hooks/useTheme";
import { SPACE } from "@theme/tokens";
import { DetailsCaret, MonoBlock } from "@features/agents/components/AgentDetailsBlock";
import { toolActionLabel, useToolLabels } from "@features/agents/toolLabels";
import type { SerializedPendingApproval } from "@features/chat/chatSerializer";
import { ComposerCard } from "@features/chat/components/ComposerCard";

function expiryLabel(expiresAtSeconds: number | null): string | null {
  if (!expiresAtSeconds) return null;
  const remainingMin = Math.floor((expiresAtSeconds * 1000 - Date.now()) / 60000);
  if (remainingMin <= 0) return "Expired";
  if (remainingMin < 60) return `Expires in ${remainingMin}m`;
  return `Expires in ${Math.round(remainingMin / 60)}h`;
}

/** An agent asks before it does something that cannot be taken back. */
export function AgentApprovalCard({
  approval,
  isActor,
  responding,
  onRespond,
}: {
  approval: SerializedPendingApproval;
  isActor: boolean;
  responding: boolean;
  onRespond: (approve: boolean) => void;
}) {
  const T = useTheme();
  useToolLabels();
  const [showArgs, setShowArgs] = useState(false);
  const hasArgs =
    !!approval.argsPreview && approval.argsPreview !== "{}" && approval.argsPreview !== "None";
  const expiry = expiryLabel(approval.expiresAtSeconds);

  return (
    <ComposerCard style={styles.card}>
      <Touch
        style={styles.head}
        onPress={() => setShowArgs((v) => !v)}
        disabled={!hasArgs}
        accessibilityHint={hasArgs ? "Shows what the agent wants to do" : undefined}
        accessibilityState={{ expanded: showArgs }}
      >
        <ShieldWarning size={24} color={T.yellow} weight="fill" />
        <View style={styles.titles}>
          <AppText variant="subhead" weight="semibold" numberOfLines={2}>
            {`Allow "${toolActionLabel(approval.toolName)}"?`}
          </AppText>
          <AppText variant="footnote" tone="secondary" numberOfLines={2}>
            {[isActor ? "The agent waits for you" : "Waiting for the requester", expiry]
              .filter(Boolean)
              .join(". ")}
          </AppText>
        </View>
        {hasArgs ? <DetailsCaret open={showArgs} /> : null}
      </Touch>
      {showArgs ? (
        <ScrollView style={styles.args}>
          <MonoBlock text={approval.argsPreview} />
        </ScrollView>
      ) : null}
      {isActor ? (
        <View style={styles.actions}>
          <Button
            size="small"
            kind="secondary"
            label="Deny"
            disabled={responding}
            onPress={() => onRespond(false)}
            style={styles.action}
          />
          <Button
            size="small"
            label="Allow"
            busy={responding}
            onPress={() => onRespond(true)}
            style={styles.action}
          />
        </View>
      ) : null}
    </ComposerCard>
  );
}

const styles = StyleSheet.create({
  card: { padding: SPACE.lg, gap: SPACE.md },
  head: { flexDirection: "row", alignItems: "center", gap: SPACE.md },
  titles: { flex: 1, minWidth: 0 },
  args: { maxHeight: 160, flexGrow: 0 },
  actions: { flexDirection: "row", gap: SPACE.sm },
  action: { flex: 1, alignSelf: "auto" },
});
