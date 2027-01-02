import React from "react";
import { StyleSheet, View } from "react-native";
import type { Icon as PhosphorIcon } from "phosphor-react-native";
import { AppText } from "@shared/components/AppText";
import { Button } from "@shared/components/Button";
import { useTheme } from "@shared/hooks/useTheme";
import { SPACE } from "@theme/tokens";
import { ComposerCard } from "@features/chat/components/ComposerCard";

type ConversationNoticeProps = {
  icon: PhosphorIcon;
  live?: boolean;
  title?: string;
  text: string;
  action?: { label: string; accessibilityLabel: string; onPress: () => void };
};

/** One line about the state of the conversation, above or in place of the composer. */
export function ConversationNotice({
  icon: Icon,
  live,
  title,
  text,
  action,
}: ConversationNoticeProps) {
  const T = useTheme();
  return (
    <ComposerCard style={styles.card}>
      <Icon size={20} color={live ? T.green : T.textDim} weight={live ? "fill" : "regular"} />
      <View style={styles.text}>
        {title ? (
          <AppText variant="subhead" weight="semibold" numberOfLines={1}>
            {title}
          </AppText>
        ) : null}
        <AppText variant={title ? "footnote" : "subhead"} tone="secondary">
          {text}
        </AppText>
      </View>
      {action ? (
        <Button
          size="small"
          label={action.label}
          onPress={action.onPress}
          accessibilityLabel={action.accessibilityLabel}
        />
      ) : null}
    </ComposerCard>
  );
}

const styles = StyleSheet.create({
  card: {
    flexDirection: "row",
    alignItems: "center",
    gap: SPACE.md,
    paddingVertical: SPACE.md,
    paddingHorizontal: SPACE.lg,
  },
  text: { flex: 1, minWidth: 0 },
});
