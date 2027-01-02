import React from "react";
import { StyleSheet, View } from "react-native";
import { useFills } from "@shared/components/surfaceLevel";
import { useTheme } from "@shared/hooks/useTheme";
import { NoteGlyph } from "@features/notes/components/NoteGlyph";
import { RADIUS } from "@theme/tokens";

const SIZE = 40;
const GLYPH = 21;

/** An `IconTile` with the icon or emoji that somebody gave the note. */
export function NoteMark({
  icon,
  isCanvas,
}: {
  icon?: { type: string; value: string } | null;
  isCanvas?: boolean;
}) {
  const T = useTheme();
  const { control } = useFills();
  return (
    <View style={[styles.tile, { backgroundColor: control }]}>
      <NoteGlyph icon={icon} isCanvas={isCanvas} size={GLYPH} color={T.textDim} />
    </View>
  );
}

const styles = StyleSheet.create({
  tile: {
    width: SIZE,
    height: SIZE,
    borderRadius: RADIUS.tile,
    borderCurve: "continuous",
    alignItems: "center",
    justifyContent: "center",
  },
});
