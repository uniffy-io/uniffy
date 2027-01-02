import React, { useState } from "react";
import { ScrollView, StyleSheet, View } from "react-native";
import type { NativeScrollEvent, NativeSyntheticEvent, StyleProp, ViewStyle } from "react-native";
import { LinearGradient } from "expo-linear-gradient";
import { withAlpha } from "@theme/colorUtils";
import { SPACE } from "@theme/tokens";

const FADE = SPACE.xxl;

type SidewaysScrollProps = {
  /** The color behind it. What goes on at the right edge fades into it. */
  behind: string;
  contentStyle?: StyleProp<ViewStyle>;
  children: React.ReactNode;
};

/** Holds what may be wider than the page, such as a table, code or a formula. */
export function SidewaysScroll({ behind, contentStyle, children }: SidewaysScrollProps) {
  const [room, setRoom] = useState(0);
  const [width, setWidth] = useState(0);
  const [atEnd, setAtEnd] = useState(false);
  const scrolls = room > 0 && width > room + 1;

  const onScroll = ({ nativeEvent }: NativeSyntheticEvent<NativeScrollEvent>) => {
    const { contentSize, layoutMeasurement, contentOffset } = nativeEvent;
    setAtEnd(contentSize.width - layoutMeasurement.width - contentOffset.x < 1);
  };

  return (
    <View>
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        bounces={false}
        scrollEnabled={scrolls}
        style={styles.scroller}
        contentContainerStyle={contentStyle}
        onLayout={(event) => setRoom(event.nativeEvent.layout.width)}
        onContentSizeChange={setWidth}
        onScroll={onScroll}
        scrollEventThrottle={32}
      >
        {children}
      </ScrollView>
      {scrolls && !atEnd ? (
        <LinearGradient
          pointerEvents="none"
          colors={[withAlpha(behind, 0), behind]}
          start={{ x: 0, y: 0 }}
          end={{ x: 1, y: 0 }}
          style={styles.fade}
        />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  // A scroll view grows by itself, which makes a chat bubble as high as it can get.
  scroller: { flexGrow: 0 },
  fade: { position: "absolute", top: 0, bottom: 0, right: 0, width: FADE },
});
