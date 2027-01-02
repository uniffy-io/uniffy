import React, { useMemo } from "react";
import { StyleSheet, View } from "react-native";
import { ArrowBendUpLeft, PencilSimple, X } from "phosphor-react-native";
import { AppText } from "@shared/components/AppText";
import { IconButton } from "@shared/components/IconButton";
import { useTheme } from "@shared/hooks/useTheme";
import { useLiveText } from "@shared/mentions/mentionStore";
import { SPACE } from "@theme/tokens";
import { ComposerCard } from "@features/chat/components/ComposerCard";
import type { SerializedMessage } from "@features/chat/chatSerializer";
import { messagePreview } from "@features/chat/messagePreview";

/** Above the composer while it answers a message or changes one. */
export function ComposeBanner({
  mode,
  message,
  onCancel,
}: {
  mode: "reply" | "edit";
  message: SerializedMessage;
  onCancel: () => void;
}) {
  const T = useTheme();
  const content = useLiveText(message.content);
  const preview = useMemo(() => messagePreview(content), [content]);
  const Icon = mode === "edit" ? PencilSimple : ArrowBendUpLeft;
  return (
    <ComposerCard style={styles.banner}>
      <Icon size={20} color={T.accentText} />
      <View style={styles.text}>
        <AppText variant="subhead" weight="semibold" numberOfLines={1}>
          {mode === "edit" ? "Edit message" : `Reply to ${message.senderName}`}
        </AppText>
        <AppText variant="footnote" tone="secondary" numberOfLines={1}>
          {preview || "Attachment"}
        </AppText>
      </View>
      <IconButton
        icon={X}
        iconSize={20}
        tone="secondary"
        label={mode === "edit" ? "Cancel edit" : "Cancel reply"}
        onPress={onCancel}
        style={styles.close}
      />
    </ComposerCard>
  );
}

const styles = StyleSheet.create({
  banner: { flexDirection: "row", alignItems: "center", gap: SPACE.md, paddingLeft: SPACE.lg },
  text: { flex: 1, minWidth: 0, paddingVertical: SPACE.sm },
  close: { marginRight: SPACE.xxs },
});
