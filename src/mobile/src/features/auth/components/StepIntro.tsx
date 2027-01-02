import React from "react";
import { StyleSheet, View } from "react-native";
import type { Icon as PhosphorIcon } from "phosphor-react-native";
import { AppText } from "@shared/components/AppText";
import { useTheme } from "@shared/hooks/useTheme";
import { SPACE } from "@theme/tokens";

/** Says what a step of the sign-in is about. */
export function StepIntro({
  icon: Icon,
  title,
  text,
}: {
  icon: PhosphorIcon;
  title: string;
  text: string;
}) {
  const T = useTheme();
  return (
    <View style={styles.wrap}>
      <View style={[styles.icon, { backgroundColor: T.accentSoft }]}>
        <Icon size={30} color={T.accentText} />
      </View>
      <AppText variant="title3" accessibilityRole="header" style={styles.centered}>
        {title}
      </AppText>
      <AppText variant="callout" tone="secondary" style={styles.centered}>
        {text}
      </AppText>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { alignItems: "center", gap: SPACE.xs },
  icon: {
    width: 60,
    height: 60,
    borderRadius: 30,
    alignItems: "center",
    justifyContent: "center",
    marginBottom: SPACE.sm,
  },
  centered: { textAlign: "center" },
});
