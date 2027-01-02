import React from "react";
import { ScrollView, StyleSheet } from "react-native";
import type { ScrollViewProps, StyleProp, ViewStyle } from "react-native";
import { SHEET_PAD_BOTTOM } from "@shared/components/BottomSheet";
import { useWindowInsets } from "@shared/navigation/windowInsets";

type ScrollStyles = {
  style?: StyleProp<ViewStyle>;
  contentContainerStyle?: StyleProp<ViewStyle>;
};

/**
 * Styles for a list that is the last thing in a sheet. It runs on to the edge of the screen, and
 * the space the sheet keeps free there lies inside of the list.
 */
export function useSheetScrollStyles({ style, contentContainerStyle }: ScrollStyles = {}) {
  const space = useWindowInsets().bottom + SHEET_PAD_BOTTOM;
  const { paddingBottom, paddingVertical, padding } =
    StyleSheet.flatten(contentContainerStyle) ?? {};
  const own = paddingBottom ?? paddingVertical ?? padding;
  return {
    style: [style, { marginBottom: -space }],
    contentContainerStyle: [
      contentContainerStyle,
      { paddingBottom: space + (typeof own === "number" ? own : 0) },
    ],
  };
}

/** The scroll view of a sheet, where nothing stands below it. */
export function SheetScroll({
  style,
  contentContainerStyle,
  ref,
  ...rest
}: ScrollViewProps & { ref?: React.Ref<ScrollView> }) {
  return (
    <ScrollView
      ref={ref}
      keyboardShouldPersistTaps="handled"
      {...rest}
      {...useSheetScrollStyles({ style, contentContainerStyle })}
    />
  );
}
