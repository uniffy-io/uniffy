import React from "react";
import { Pressable, StyleSheet, Text, View, useColorScheme } from "react-native";
import { WarningCircle } from "phosphor-react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { reloadAppAsync } from "expo";
import { DARK, LIGHT } from "@theme/theme";
import { RADIUS, SPACE } from "@theme/tokens";
import { FONT, TYPE } from "@theme/typography";

export type ErrorFallbackProps = { error?: Error; resetError?: () => void };

/** Stands in for the whole app, so nothing here may read a provider. */
export function ErrorFallback({ error }: ErrorFallbackProps) {
  const insets = useSafeAreaInsets();
  const colorScheme = useColorScheme();
  const T = colorScheme === "dark" ? DARK : LIGHT;

  return (
    <View
      style={[
        styles.container,
        { backgroundColor: T.pageBg, paddingTop: insets.top, paddingBottom: insets.bottom + 72 },
      ]}
    >
      <View style={[styles.icon, { backgroundColor: T.surface }]}>
        <WarningCircle size={30} color={T.textDim} />
      </View>
      <Text style={[TYPE.title3, styles.centered, { color: T.text }]}>Something went wrong</Text>
      <Text style={[TYPE.callout, styles.centered, { color: T.textDim }]}>
        Reload the app to go on.
      </Text>
      {__DEV__ && error && (
        <Text style={[TYPE.footnote, styles.centered, { color: T.textDim }]}>
          {/* Dev-only diagnostics behind __DEV__; never rendered in production. */}
          {/* eslint-disable-next-line uniffy/no-raw-error-display */}
          {error.message}
        </Text>
      )}
      <Pressable
        style={({ pressed }) => [
          styles.button,
          { backgroundColor: T.accent, opacity: pressed ? 0.6 : 1 },
        ]}
        onPress={() => reloadAppAsync()}
        accessibilityRole="button"
      >
        <Text style={[TYPE.headline, styles.label, { color: T.onAccent }]}>Reload app</Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: SPACE.xxxl,
    gap: SPACE.sm,
  },
  icon: {
    width: 64,
    height: 64,
    borderRadius: 32,
    alignItems: "center",
    justifyContent: "center",
    marginBottom: SPACE.sm,
  },
  centered: { textAlign: "center", maxWidth: 320 },
  button: {
    minHeight: 50,
    justifyContent: "center",
    paddingHorizontal: SPACE.xl,
    borderRadius: RADIUS.chip,
    marginTop: SPACE.lg,
  },
  label: { fontWeight: FONT.semibold },
});
