import React, { useState } from "react";
import { StyleSheet } from "react-native";
import { runOnJS, useAnimatedReaction } from "react-native-reanimated";
import type { DerivedValue } from "react-native-reanimated";
import Svg from "react-native-svg";
import { TILE, isSameRange, overlaps, tilesAround } from "@features/projects/tileGrid";
import type { Rect, SeenPart, TileRange } from "@features/projects/tileGrid";

export type CanvasShape = {
  bounds: Rect;
  /** In the coordinates of the canvas, with a key. */
  element: React.ReactElement;
};

type SvgTilesProps = { shapes: readonly CanvasShape[]; seen: DerivedValue<SeenPart> };

/**
 * Lines on a canvas that is far larger than the screen. An `Svg` paints all of itself into one
 * bitmap, and Android ends the app when that is above 100 MB. So only tiles near the screen exist.
 */
export function SvgTiles({ shapes, seen }: SvgTilesProps) {
  const [range, setRange] = useState<TileRange | null>(null);
  useAnimatedReaction(
    () => tilesAround(seen.value),
    (next, before) => {
      if (!before || !isSameRange(next, before)) runOnJS(setRange)(next);
    },
  );
  if (!range) return null;

  const tiles: React.ReactElement[] = [];
  for (let row = range.top; row <= range.bottom; row++) {
    for (let column = range.left; column <= range.right; column++) {
      tiles.push(
        <SvgTile
          key={`${range.size}-${column}-${row}`}
          x={column * range.size}
          y={row * range.size}
          size={range.size}
          shapes={shapes}
        />,
      );
    }
  }
  return <>{tiles}</>;
}

const SvgTile = React.memo(function SvgTile({
  x,
  y,
  size,
  shapes,
}: {
  x: number;
  y: number;
  size: number;
  shapes: readonly CanvasShape[];
}) {
  const area = { x, y, width: size, height: size };
  const inside = shapes.filter(({ bounds }) => overlaps(bounds, area));
  if (inside.length === 0) return null;
  return (
    <Svg
      width={TILE}
      height={TILE}
      viewBox={`${x} ${y} ${size} ${size}`}
      pointerEvents="none"
      style={[styles.tile, { left: x, top: y, transform: [{ scale: size / TILE }] }]}
    >
      {inside.map(({ element }) => element)}
    </Svg>
  );
});

const styles = StyleSheet.create({
  tile: { position: "absolute", transformOrigin: "0% 0%" },
});
