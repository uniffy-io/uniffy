import React, { useEffect } from "react";
import { AccessibilityInfo, Linking, StyleSheet, View } from "react-native";
import { AppText } from "@shared/components/AppText";
import { Button } from "@shared/components/Button";
import { SPACE } from "@theme/tokens";
import { useCall } from "@features/calls/CallContext";
import { CallTopCard, CallTopStack } from "@features/calls/components/CallTopCard";

export function CallFeedback() {
  const { feedback: message, clearFeedback } = useCall();
  useEffect(() => {
    if (message) AccessibilityInfo.announceForAccessibility(message);
  }, [message]);
  if (!message) return null;
  return (
    <CallTopStack>
      <CallTopCard accessibilityLiveRegion="polite">
        <AppText variant="callout" style={styles.message}>
          {message}
        </AppText>
        <View style={styles.actions}>
          {/settings/i.test(message) ? (
            <Button
              kind="plain"
              size="small"
              label="Open settings"
              accessibilityLabel="Open app settings"
              onPress={() => void Linking.openSettings().catch(() => {})}
            />
          ) : null}
          <Button
            kind="plain"
            size="small"
            label="Dismiss"
            accessibilityLabel="Dismiss call message"
            onPress={clearFeedback}
          />
        </View>
      </CallTopCard>
    </CallTopStack>
  );
}

const styles = StyleSheet.create({
  message: { paddingHorizontal: SPACE.xs, paddingTop: SPACE.xs },
  actions: { flexDirection: "row", justifyContent: "flex-end", gap: SPACE.sm, marginTop: SPACE.xs },
});
