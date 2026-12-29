import React from "react";
import { View, Text, StyleSheet } from "react-native";
import { Stop, WarningCircle } from "phosphor-react-native";
import type { ThemeColors } from "@theme/theme";
import { FONT } from "@theme/typography";
import { agentRunEnd } from "@features/chat/agentRunEnd";
import type { SerializedMessage } from "@features/chat/chatSerializer";

const MARKERS = {
  stopped: { icon: Stop, label: "Response stopped" },
  interrupted: { icon: WarningCircle, label: "Response interrupted" },
} as const;

/** Under the question of an agent run that ended early; nothing under any other message. */
export function AgentRunEndMarker({ message, T }: { message: SerializedMessage; T: ThemeColors }) {
  const end = agentRunEnd(message);
  if (!end) return null;
  const { icon: Icon, label } = MARKERS[end];
  return (
    <View style={[styles.marker, { backgroundColor: T.surfaceHover }]}>
      <Icon size={10} color={T.textDim} weight="fill" />
      <Text style={[styles.label, { color: T.textDim }]}>{label}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  marker: {
    flexDirection: "row",
    alignItems: "center",
    alignSelf: "flex-start",
    gap: 4,
    marginTop: 3,
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: 999,
  },
  label: { fontSize: 11, fontFamily: FONT.medium },
});
