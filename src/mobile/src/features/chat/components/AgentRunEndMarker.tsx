import React from "react";
import { StyleSheet, View } from "react-native";
import { StopCircle, WarningCircle } from "phosphor-react-native";
import { AppText } from "@shared/components/AppText";
import { useTheme } from "@shared/hooks/useTheme";
import { SPACE } from "@theme/tokens";
import { agentRunEnd } from "@features/chat/agentRunEnd";
import type { SerializedMessage } from "@features/chat/chatSerializer";

const MARKERS = {
  stopped: { icon: StopCircle, label: "Response stopped" },
  interrupted: { icon: WarningCircle, label: "Response interrupted" },
} as const;

/** Under the question of an agent run that ended early; nothing under any other message. */
export function AgentRunEndMarker({ message }: { message: SerializedMessage }) {
  const T = useTheme();
  const end = agentRunEnd(message);
  if (!end) return null;
  const { icon: Icon, label } = MARKERS[end];
  return (
    <View style={styles.marker}>
      <Icon size={16} color={T.textDim} />
      <AppText variant="footnote" tone="secondary">
        {label}
      </AppText>
    </View>
  );
}

const styles = StyleSheet.create({
  marker: { flexDirection: "row", alignItems: "center", gap: SPACE.xs, marginTop: SPACE.xs },
});
