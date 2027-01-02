import React from "react";
import { StyleSheet, View } from "react-native";
import { CheckCircle } from "phosphor-react-native";
import { useTheme } from "@shared/hooks/useTheme";

/** Tells whether an item is part of the selection. */
export function SelectMark({ selected, size = 24 }: { selected: boolean; size?: number }) {
  const T = useTheme();
  if (selected) return <CheckCircle size={size} color={T.accentText} weight="fill" />;
  return (
    // As large as the disc of the checked icon.
    <View style={{ width: size, height: size, padding: size / 12 }}>
      <View style={[styles.ring, { borderColor: T.outline, borderRadius: size / 2 }]} />
    </View>
  );
}

const styles = StyleSheet.create({ ring: { flex: 1, borderWidth: 1.5 } });
