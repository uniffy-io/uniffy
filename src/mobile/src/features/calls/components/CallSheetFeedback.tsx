import React from "react";
import { StyleSheet, View } from "react-native";
import { WarningCircle } from "phosphor-react-native";
import { AppText } from "@shared/components/AppText";
import { Button } from "@shared/components/Button";
import { useFills } from "@shared/components/surfaceLevel";
import { useTheme } from "@shared/hooks/useTheme";
import { GUTTER, RADIUS, SPACE } from "@theme/tokens";
import { useCall } from "@features/calls/CallContext";

// A sheet is its own Modal window, so the shell's CallFeedback banner draws
// underneath it while it is open. Sheets that run call actions repeat the
// message inline; CallFeedback still announces it and takes over once the
// sheet closes.
export function CallSheetFeedback() {
  const T = useTheme();
  const fills = useFills();
  const { feedback, clearFeedback } = useCall();
  if (!feedback) return null;
  return (
    <View style={[styles.row, { backgroundColor: fills.group }]}>
      <WarningCircle size={20} color={T.red} />
      <AppText variant="subhead" style={styles.message}>
        {feedback}
      </AppText>
      <Button
        kind="plain"
        size="small"
        label="Dismiss"
        accessibilityLabel="Dismiss call message"
        onPress={clearFeedback}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: SPACE.sm,
    marginHorizontal: GUTTER,
    marginBottom: SPACE.sm,
    paddingLeft: SPACE.md,
    paddingRight: SPACE.xs,
    paddingVertical: SPACE.sm,
    borderRadius: RADIUS.menu,
  },
  message: { flex: 1 },
});
