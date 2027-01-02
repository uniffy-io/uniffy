import React from "react";
import { StyleSheet, View } from "react-native";
import { AppText } from "@shared/components/AppText";
import { useScreenState } from "@shared/components/screenState";
import { GUTTER } from "@theme/tokens";

/**
 * The title of a note, a task or an event inside its page. The header repeats it with
 * `titleOnScroll` as soon as this one is out of sight. Sits directly in the scroll content.
 */
export function PageTitle({ children }: { children: string }) {
  const { setTitleEnd } = useScreenState();
  return (
    <View
      style={styles.wrap}
      onLayout={(event) => {
        const { y, height } = event.nativeEvent.layout;
        setTitleEnd(y + height);
      }}
    >
      <AppText variant="title1" accessibilityRole="header">
        {children}
      </AppText>
    </View>
  );
}

const styles = StyleSheet.create({ wrap: { paddingHorizontal: GUTTER } });
