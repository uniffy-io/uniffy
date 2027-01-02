import React, { useEffect } from "react";
import { AccessibilityInfo, StyleSheet, View } from "react-native";
import type { StyleProp, ViewStyle } from "react-native";
import { WifiSlash } from "phosphor-react-native";
import { AppText } from "@shared/components/AppText";
import { StateMessage } from "@shared/components/EmptyState";
import { GUTTER } from "@theme/tokens";

export const OFFLINE_TITLE = "You are offline";
const TEXT = "This loads when you are connected again.";
export const OFFLINE_LINE = `${OFFLINE_TITLE}. ${TEXT}`;

/**
 * Stands where content would be while the phone has no network. Without a button, since the waiting
 * reads go on by themselves. `LoadingState`, `ErrorState` and `RetryLine` turn into it.
 */
export function OfflineState({
  secondaryAction,
}: {
  secondaryAction?: { label: string; onPress: () => void };
}) {
  useEffect(() => {
    AccessibilityInfo.announceForAccessibility(OFFLINE_LINE);
  }, []);
  return (
    <StateMessage
      icon={WifiSlash}
      title={OFFLINE_TITLE}
      text={TEXT}
      secondaryAction={secondaryAction}
      actionKind="secondary"
    />
  );
}

/** The same for one part of a page. */
export function OfflineLine({ style }: { style?: StyleProp<ViewStyle> }) {
  return (
    <View style={[styles.line, style]}>
      <AppText variant="subhead" tone="secondary">
        {OFFLINE_LINE}
      </AppText>
    </View>
  );
}

const styles = StyleSheet.create({
  line: { minHeight: 52, justifyContent: "center", paddingHorizontal: GUTTER },
});
