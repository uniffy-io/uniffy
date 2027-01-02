import React, { useEffect, useState } from "react";
import { StyleSheet } from "react-native";
import * as Clipboard from "expo-clipboard";
import { Check, Copy } from "phosphor-react-native";
import { Touch } from "@shared/components/Touch";
import { useTheme } from "@shared/hooks/useTheme";
import { perPlatform } from "@theme/platform";
import { TOUCH } from "@theme/tokens";

const SIZE = 28;
const ICON = 16;
const COPIED_MS = 2000;
const SLOP = (perPlatform(TOUCH) - SIZE) / 2;

/** Copies code as it is written, and says so for a moment. */
export function CopyCodeButton({ text }: { text: string }) {
  const T = useTheme();
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), COPIED_MS);
    return () => clearTimeout(timer);
  }, [copied]);
  return (
    <Touch
      borderless
      hitSlop={SLOP}
      style={styles.button}
      accessibilityLabel={copied ? "Copied" : "Copy code"}
      accessibilityLiveRegion="polite"
      onPress={() => {
        void Clipboard.setStringAsync(text);
        setCopied(true);
      }}
    >
      {copied ? (
        <Check size={ICON} color={T.green} weight="bold" />
      ) : (
        <Copy size={ICON} color={T.textDim} />
      )}
    </Touch>
  );
}

const styles = StyleSheet.create({
  button: { width: SIZE, height: SIZE, alignItems: "center", justifyContent: "center" },
});
