import React from "react";
import { ActivityIndicator, StyleSheet, View } from "react-native";
import { Button } from "@shared/components/Button";
import { OfflineLine } from "@shared/components/OfflineState";
import { RetryLine } from "@shared/components/RetryLine";
import { useOffline } from "@shared/hooks/useOffline";
import { useTheme } from "@shared/hooks/useTheme";
import { SPACE } from "@theme/tokens";

/**
 * Last line of a list that loads page by page. A failed page needs its own retry, since the end of
 * the list was already reached.
 */
export function NextPage({
  loading,
  failed = false,
  onRetry,
  onMore,
  testID,
}: {
  loading: boolean;
  failed?: boolean;
  onRetry?: () => void;
  /** For rows that are part of a longer page, where scrolling does not ask for more. */
  onMore?: () => void;
  testID?: string;
}) {
  const T = useTheme();
  const offline = useOffline();
  if (loading && offline) return <OfflineLine />;
  if (failed && onRetry) return <RetryLine text="The rest could not be loaded" onRetry={onRetry} />;
  if (onMore) {
    return (
      <View style={styles.space}>
        <Button
          size="small"
          kind="secondary"
          label="Show more"
          busy={loading}
          onPress={onMore}
          testID={testID}
        />
      </View>
    );
  }
  return loading ? <ActivityIndicator color={T.textDim} style={styles.space} /> : null;
}

const styles = StyleSheet.create({ space: { paddingVertical: SPACE.lg } });
