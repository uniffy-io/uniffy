import React from "react";
import { StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { AppText } from "@shared/components/AppText";
import { Screen } from "@shared/components/Screen";
import { ScreenScroll } from "@shared/components/ScreenScroll";
import { GUTTER, SPACE } from "@theme/tokens";

type EntryScreenProps = {
  title: string;
  text?: string;
  children: React.ReactNode;
};

/** A page on the way into the app. It has no header, so its title stands in the content. */
export function EntryScreen({ title, text, children }: EntryScreenProps) {
  const insets = useSafeAreaInsets();
  return (
    <Screen background="grouped">
      <View style={[styles.fill, { paddingTop: insets.top }]}>
        <ScreenScroll
          keyboard
          contentInsetAdjustmentBehavior="never"
          contentContainerStyle={{ paddingTop: 0, paddingBottom: insets.bottom + SPACE.xxl }}
        >
          <View style={styles.titles}>
            <AppText variant="largeTitle" accessibilityRole="header">
              {title}
            </AppText>
            {text ? (
              <AppText variant="callout" tone="secondary">
                {text}
              </AppText>
            ) : null}
          </View>
          {children}
        </ScreenScroll>
      </View>
    </Screen>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  titles: { gap: SPACE.xs, paddingTop: SPACE.xxxl, paddingHorizontal: GUTTER },
});
