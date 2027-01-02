import React from "react";
import { Modal, StyleSheet, View } from "react-native";
import type { Icon as PhosphorIcon } from "phosphor-react-native";
import { AppText } from "@shared/components/AppText";
import { Button } from "@shared/components/Button";
import { SurfaceLevelContext } from "@shared/components/surfaceLevel";
import { FADE_REMOVAL_MS, useModalTurn } from "@shared/hooks/useModalTurn";
import { useTheme } from "@shared/hooks/useTheme";
import { RADIUS, SPACE } from "@theme/tokens";

type CallDialogAction = { label: string; accessibilityLabel?: string; onPress: () => void };

/** One question about a call, in the middle of the screen. */
export function CallDialog({
  icon: Icon,
  live,
  message,
  primary,
  secondary,
  onClose,
}: {
  icon: PhosphorIcon;
  /** The call still runs. */
  live: boolean;
  message: string;
  primary: CallDialogAction;
  secondary: CallDialogAction;
  onClose: () => void;
}) {
  const T = useTheme();
  const { stage, modalProps } = useModalTurn(true, FADE_REMOVAL_MS);
  if (stage === "hidden") return null;

  return (
    <Modal {...modalProps} transparent animationType="fade" onRequestClose={onClose}>
      <View style={styles.scrim}>
        <SurfaceLevelContext.Provider value="sheet">
          <View style={[styles.card, { backgroundColor: T.sheet }]}>
            <Icon size={32} color={live ? T.green : T.red} weight="fill" />
            <AppText variant="headline" accessibilityRole="alert" style={styles.message}>
              {message}
            </AppText>
            <View style={styles.buttons}>
              <Button full {...primary} />
              <Button full kind="secondary" {...secondary} />
            </View>
          </View>
        </SurfaceLevelContext.Provider>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  scrim: {
    flex: 1,
    backgroundColor: "rgba(0,0,0,0.5)",
    alignItems: "center",
    justifyContent: "center",
    padding: SPACE.xxxl,
  },
  card: {
    width: "100%",
    maxWidth: 340,
    borderRadius: RADIUS.sheet,
    borderCurve: "continuous",
    alignItems: "center",
    gap: SPACE.lg,
    padding: SPACE.xxl,
  },
  message: { textAlign: "center" },
  buttons: { alignSelf: "stretch", gap: SPACE.sm, marginTop: SPACE.xs },
});
