import React from "react";
import { StyleSheet, View } from "react-native";
import { AppText } from "@shared/components/AppText";
import { Button } from "@shared/components/Button";
import { OFFLINE_LINE } from "@shared/components/OfflineState";
import { useTheme } from "@shared/hooks/useTheme";
import { useOnlineRetry } from "@shared/media/useOnlineRetry";
import { fileColor, fileKind } from "@shared/files/fileKinds";
import { MIN_PREVIEW_HEIGHT } from "@features/files/usePreviewHeight";
import { readableTint } from "@theme/contrast";
import { SPACE } from "@theme/tokens";

/** Stands in for a preview that does not exist or did not load. */
export function PreviewNotice({
  ext,
  mimeType,
  text,
  onRetry,
  onOnline = onRetry,
}: {
  ext: string;
  mimeType?: string;
  text: string;
  onRetry?: () => void;
  /** Runs when the network is back. Differs from `onRetry` where that one starts to play. */
  onOnline?: () => void;
}) {
  const T = useTheme();
  const Icon = fileKind(ext, mimeType).icon;
  const color = fileColor(ext);
  const waiting = useOnlineRetry(onOnline);
  return (
    <View style={[styles.wrap, { backgroundColor: T.surface }]}>
      <Icon size={48} color={color ? readableTint(color, T).fg : T.textDim} />
      <AppText variant="subhead" tone="secondary" style={styles.text}>
        {waiting ? OFFLINE_LINE : text}
      </AppText>
      {onRetry && !waiting ? (
        <Button label="Try again" kind="secondary" size="small" onPress={onRetry} />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: {
    minHeight: MIN_PREVIEW_HEIGHT,
    alignItems: "center",
    justifyContent: "center",
    gap: SPACE.md,
    padding: SPACE.xxl,
  },
  text: { textAlign: "center" },
});
