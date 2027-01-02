import React, { useState } from "react";
import { StyleSheet, View } from "react-native";
import * as Clipboard from "expo-clipboard";
import { Check, Copy } from "phosphor-react-native";
import { AppText } from "@shared/components/AppText";
import { Button } from "@shared/components/Button";
import { useFills } from "@shared/components/surfaceLevel";
import { perPlatform } from "@theme/platform";
import { RADIUS, SPACE } from "@theme/tokens";
import { FONT, MONO } from "@theme/typography";

/** The codes are shown once, so copying them all is one tap. */
export function RecoveryCodes({ codes }: { codes: string[] }) {
  const fills = useFills();
  const [copied, setCopied] = useState(false);
  return (
    <View style={styles.wrap}>
      <View style={[styles.box, { backgroundColor: fills.group }]}>
        {codes.map((code) => (
          <AppText key={code} variant="callout" selectable style={styles.code}>
            {code}
          </AppText>
        ))}
      </View>
      <Button
        full
        kind="secondary"
        icon={copied ? Check : Copy}
        label={copied ? "Copied" : "Copy all codes"}
        onPress={() => {
          void Clipboard.setStringAsync(codes.join("\n"));
          setCopied(true);
        }}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { gap: SPACE.lg },
  box: {
    flexDirection: "row",
    flexWrap: "wrap",
    justifyContent: "center",
    rowGap: SPACE.sm,
    columnGap: SPACE.xl,
    padding: SPACE.lg,
    borderRadius: perPlatform(RADIUS.card),
    borderCurve: "continuous",
  },
  code: { fontFamily: MONO, fontWeight: FONT.medium },
});
