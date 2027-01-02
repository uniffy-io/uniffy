import React from "react";
import { StyleSheet, View } from "react-native";
import type { StyleProp, ViewStyle } from "react-native";
import { AppText } from "@shared/components/AppText";
import { Button } from "@shared/components/Button";
import { OfflineLine } from "@shared/components/OfflineState";
import { useOffline } from "@shared/hooks/useOffline";
import { useRetry } from "@shared/hooks/useRetry";
import { GUTTER, SPACE } from "@theme/tokens";

/** One part of a page did not load, while the rest of it stands. A whole page has `ErrorState`. */
export function RetryLine({
  text,
  onRetry,
  busy,
  testID,
  style,
}: {
  text: string;
  /** A promise keeps the button busy. */
  onRetry: () => unknown;
  busy?: boolean;
  /** On the button. */
  testID?: string;
  style?: StyleProp<ViewStyle>;
}) {
  const [retry, pending] = useRetry(onRetry);
  const offline = useOffline();
  if (offline) return <OfflineLine style={style} />;
  return (
    <View style={[styles.line, style]}>
      <AppText variant="subhead" tone="secondary" style={styles.text}>
        {text}
      </AppText>
      <Button
        size="small"
        kind="secondary"
        label="Try again"
        accessibilityLabel={`Try again. ${text}`}
        busy={busy || pending}
        onPress={retry}
        testID={testID}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  line: {
    flexDirection: "row",
    alignItems: "center",
    gap: SPACE.md,
    minHeight: 52,
    paddingHorizontal: GUTTER,
  },
  text: { flex: 1 },
});
