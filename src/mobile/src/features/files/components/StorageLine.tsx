import React from "react";
import { StyleSheet, View } from "react-native";
import { AppText } from "@shared/components/AppText";
import { ProgressBar } from "@shared/components/ProgressBar";
import type { StorageUsage } from "@features/files/useFiles";
import { GUTTER, SPACE } from "@theme/tokens";

const NEARLY_FULL = 90;

/** How much space the files take, at the end of the list. */
export function StorageLine({ usage }: { usage: StorageUsage }) {
  const nearlyFull = !!usage.quota && usage.usagePercent >= NEARLY_FULL;
  return (
    <View style={styles.wrap}>
      <AppText variant="footnote" tone={nearlyFull ? "danger" : "secondary"}>
        {usage.quota ? `${usage.used} of ${usage.quota} used` : `${usage.used} used`}
      </AppText>
      {usage.quota ? (
        <ProgressBar percent={usage.usagePercent} tone={nearlyFull ? "danger" : "neutral"} />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { paddingHorizontal: GUTTER, paddingVertical: SPACE.lg, gap: SPACE.sm },
});
