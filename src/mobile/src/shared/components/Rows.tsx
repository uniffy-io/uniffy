import React from "react";
import { StyleSheet, View } from "react-native";
import { useFills } from "@shared/components/surfaceLevel";

/**
 * Rows of a page that is no `ScreenList`. A line belongs between two rows, so the one below the
 * last row is pushed out of the clipped box, whatever row that is.
 */
export function Rows({ children }: { children: React.ReactNode }) {
  return (
    <View style={styles.box}>
      <View style={styles.rows}>{children}</View>
    </View>
  );
}

/** Covers the line of the row above it, for what follows a run of rows inside one list. */
export function RowsEnd() {
  const { background } = useFills();
  return <View style={[styles.end, { backgroundColor: background }]} />;
}

const styles = StyleSheet.create({
  box: { overflow: "hidden" },
  rows: { marginBottom: -StyleSheet.hairlineWidth },
  // A row can end between two pixels, and its line then reaches one further.
  end: {
    height: 2 * StyleSheet.hairlineWidth,
    marginVertical: -StyleSheet.hairlineWidth,
  },
});
