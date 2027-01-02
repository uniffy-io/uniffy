import React from "react";
import { StyleSheet, View } from "react-native";
import type { Icon as PhosphorIcon } from "phosphor-react-native";
import { AppText } from "@shared/components/AppText";
import { Button } from "@shared/components/Button";
import { IconTile } from "@shared/components/IconTile";
import { OFFLINE_LINE } from "@shared/components/OfflineState";
import { SurfaceLevelContext, useFills } from "@shared/components/surfaceLevel";
import { useOnlineRetry } from "@shared/media/useOnlineRetry";
import { RADIUS, SPACE } from "@theme/tokens";

/** Stands in a text for a picture, video or sound that cannot be shown. */
export function MediaNotice({
  icon,
  name,
  text,
  onRetry,
  onOnline = onRetry,
  action,
}: {
  icon: PhosphorIcon;
  name: string;
  text: string;
  onRetry?: () => void;
  /** Runs when the network is back. Differs from `onRetry` where that one starts to play. */
  onOnline?: () => void;
  action?: { label: string; onPress: () => void };
}) {
  const fills = useFills();
  const waiting = useOnlineRetry(onOnline);
  const button = onRetry && !waiting ? { label: "Try again", onPress: onRetry } : action;
  return (
    <SurfaceLevelContext.Provider value={fills.groupLevel}>
      <View style={[styles.row, { backgroundColor: fills.group }]}>
        <IconTile icon={icon} />
        <View style={styles.words}>
          <AppText variant="callout" weight="semibold" tone="secondary" numberOfLines={2}>
            {name}
          </AppText>
          <AppText variant="footnote" tone="secondary">
            {waiting ? OFFLINE_LINE : text}
          </AppText>
        </View>
        {button ? (
          <Button
            kind="secondary"
            size="small"
            label={button.label}
            accessibilityLabel={`${button.label}, ${name}`}
            onPress={button.onPress}
          />
        ) : null}
      </View>
    </SurfaceLevelContext.Provider>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: SPACE.md,
    padding: SPACE.md,
    borderRadius: RADIUS.block,
    borderCurve: "continuous",
  },
  words: { flex: 1, minWidth: 0 },
});
