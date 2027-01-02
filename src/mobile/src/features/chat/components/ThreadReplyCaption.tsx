import React from "react";
import { StyleSheet } from "react-native";
import { ArrowBendDownRight } from "phosphor-react-native";
import { AppText } from "@shared/components/AppText";
import { Touch } from "@shared/components/Touch";
import { useTheme } from "@shared/hooks/useTheme";
import { SPACE } from "@theme/tokens";
import type { SerializedThreadReplyContext } from "@features/chat/chatSerializer";
import { MESSAGE_LINE_SLOP } from "@features/chat/messageMetrics";

/** The optional preview uses a cached root; opening the thread fetches its content. */
export function ThreadReplyCaption({
  context,
  rootPreview,
  onPress,
}: {
  context: SerializedThreadReplyContext;
  rootPreview?: string;
  onPress: (rootMessageId: string) => void;
}) {
  const T = useTheme();
  return (
    <Touch
      style={styles.caption}
      onPress={() => onPress(context.rootMessageId)}
      hitSlop={MESSAGE_LINE_SLOP}
      accessibilityLabel="Replied to a thread. Open the thread"
    >
      <ArrowBendDownRight size={16} color={T.textDim} />
      <AppText variant="footnote" tone="secondary" numberOfLines={1} style={styles.text}>
        {rootPreview ? `Replied to: ${rootPreview}` : "Replied to a thread"}
      </AppText>
    </Touch>
  );
}

const styles = StyleSheet.create({
  caption: { flexDirection: "row", alignItems: "center", gap: SPACE.xs, marginTop: SPACE.xs },
  text: { flexShrink: 1 },
});
