import React from "react";
import { StyleSheet, View } from "react-native";
import type { Icon as PhosphorIcon } from "phosphor-react-native";
import { useFills } from "@shared/components/surfaceLevel";
import { useTheme } from "@shared/hooks/useTheme";
import { readableTint } from "@theme/contrast";
import { RADIUS } from "@theme/tokens";

type IconTileProps = {
  icon: PhosphorIcon;
  size?: number;
  /** A color people picked for the item. Without one the tile is neutral. */
  color?: string;
};

/** Icon on a rounded square, the leading slot of a row that stands for a thing. */
export function IconTile({ icon: Icon, size = 40, color }: IconTileProps) {
  const T = useTheme();
  const fills = useFills();
  const tint = color ? readableTint(color, T) : { fg: T.textDim, bg: fills.control };
  return (
    <View
      style={[
        styles.tile,
        {
          width: size,
          height: size,
          borderRadius: Math.min(RADIUS.tile, size * 0.3),
          backgroundColor: tint.bg,
        },
      ]}
    >
      <Icon size={Math.round(size * 0.52)} color={tint.fg} />
    </View>
  );
}

const styles = StyleSheet.create({
  tile: { alignItems: "center", justifyContent: "center", borderCurve: "continuous" },
});
