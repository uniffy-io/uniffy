import React from "react";
import { StyleSheet, View } from "react-native";
import { Info, WarningCircle } from "phosphor-react-native";
import { AnnouncedText } from "@shared/components/AnnouncedText";
import { useTheme } from "@shared/hooks/useTheme";
import { readableTint } from "@theme/contrast";
import { perPlatform } from "@theme/platform";
import { RADIUS, SPACE } from "@theme/tokens";
import { TYPE } from "@theme/typography";

/** The answer to what the person just did in a form: a refusal, or that something worked. */
export function FormNotice({
  children,
  tone = "error",
}: {
  children: string;
  tone?: "error" | "info";
}) {
  const T = useTheme();
  const tint = tone === "error" ? readableTint(T.red, T) : { fg: T.accentText, bg: T.accentSoft };
  const Icon = tone === "error" ? WarningCircle : Info;
  return (
    <View style={[styles.box, { backgroundColor: tint.bg }]}>
      <Icon size={20} color={tint.fg} />
      <AnnouncedText style={[styles.text, { color: T.text }]}>{children}</AnnouncedText>
    </View>
  );
}

const styles = StyleSheet.create({
  box: {
    flexDirection: "row",
    gap: SPACE.md,
    padding: SPACE.md,
    borderRadius: perPlatform(RADIUS.field),
    borderCurve: "continuous",
  },
  text: { ...TYPE.subhead, flex: 1 },
});
