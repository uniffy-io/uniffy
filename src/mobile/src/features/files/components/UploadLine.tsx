import React from "react";
import { StyleSheet, View } from "react-native";
import { AppText } from "@shared/components/AppText";
import { ProgressBar } from "@shared/components/ProgressBar";
import { useUploads } from "@features/files/uploads";
import { GUTTER, SPACE } from "@theme/tokens";

/** Progress of the running uploads, above the files of every folder. */
export function UploadLine() {
  const { count, percent } = useUploads();
  if (count === 0) return null;
  const label = count === 1 ? "Uploading" : `Uploading ${count} files`;
  return (
    <View
      style={styles.wrap}
      accessible
      accessibilityRole="progressbar"
      accessibilityLabel={label}
      accessibilityValue={{ min: 0, max: 100, now: percent }}
    >
      <View style={styles.line}>
        <AppText variant="footnote" tone="secondary" style={styles.label}>
          {label}
        </AppText>
        {percent > 0 ? (
          <AppText variant="footnote" tone="secondary">
            {percent}%
          </AppText>
        ) : null}
      </View>
      <ProgressBar percent={percent} tone="accent" />
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { paddingHorizontal: GUTTER, paddingVertical: SPACE.sm, gap: 6 },
  line: { flexDirection: "row" },
  label: { flex: 1 },
});
