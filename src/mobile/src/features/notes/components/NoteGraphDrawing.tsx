import React, { useMemo } from "react";
import { Circle, G, Line, Polygon, Text as SvgText } from "react-native-svg";
import { useTheme } from "@shared/hooks/useTheme";
import {
  LABEL_GAP,
  LABEL_SIZE,
  dotRadius,
  labeledNodes,
  shortLabel,
} from "@features/notes/noteGraphLayout";
import type { GraphLink, SimNode } from "@features/notes/useNotesGraph";
import { perPlatform } from "@theme/platform";
import { FONT } from "@theme/typography";

const ARROW_SIZE = 4; // half-width of arrowhead triangle
const ARROW_MAX = 4; // arrowheads drawn along one highlighted edge
const ARROW_MIN_GAP = 90; // px of edge each arrowhead wants to itself
const DIMMED = 0.25;
// Text in a drawing does not inherit the font of the app.
const FAMILY = perPlatform({ ios: undefined, android: "sans-serif" });

// Arrowheads pointing away from the selected node, at rest. An animated prop on an SVG child
// invalidates the canvas bitmap on every frame of it, which re-rasterises the entire graph for as
// long as anything is selected. Direction is what the arrows are for, and standing still they say
// it just as well.
function directionArrows(
  from: SimNode,
  to: SimNode,
  zoom: number,
  color: string,
): React.ReactElement[] {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const length = Math.sqrt(dx * dx + dy * dy) * zoom;
  if (length < 12) return [];
  const angle = Math.atan2(dy, dx) * (180 / Math.PI);
  const count = Math.max(1, Math.min(ARROW_MAX, Math.floor(length / ARROW_MIN_GAP)));
  const tip = ARROW_SIZE * 1.4;
  const back = -ARROW_SIZE * 0.7;
  return Array.from({ length: count }, (_, i) => {
    const t = (i + 0.5) / count;
    return (
      <G
        key={i}
        transform={`translate(${from.x + dx * t},${from.y + dy * t}) rotate(${angle}) scale(${1 / zoom})`}
      >
        <Polygon points={`${tip},0 ${back},${ARROW_SIZE} ${back},${-ARROW_SIZE}`} fill={color} />
      </G>
    );
  });
}

type NoteGraphDrawingProps = {
  nodes: SimNode[];
  links: GraphLink[];
  selected: SimNode | null;
  /** Zoom of the last finished gesture. Names and lines keep their size on the screen with it. */
  zoom: number;
  /** Names appear when the nodes have come to rest. */
  settled: boolean;
};

/** Notes as dots and links as lines, in the coordinates of the layout. */
export const NoteGraphDrawing = React.memo(function NoteGraphDrawing({
  nodes,
  links,
  selected,
  zoom,
  settled,
}: NoteGraphDrawingProps) {
  const T = useTheme();
  const byId = useMemo(() => new Map(nodes.map((node) => [node.id, node])), [nodes]);

  // The selected node and what it links to. Everything else is dimmed.
  const focused = useMemo(() => {
    if (!selected) return null;
    const ids = new Set([selected.id]);
    for (const link of links) {
      if (link.source === selected.id) ids.add(link.target);
      if (link.target === selected.id) ids.add(link.source);
    }
    return ids;
  }, [selected, links]);

  const labeled = useMemo(
    () => (settled ? labeledNodes(nodes, zoom, focused) : new Set<string>()),
    [settled, nodes, zoom, focused],
  );

  const line = 1 / zoom;
  return (
    <>
      {links.map((link, i) => {
        const source = byId.get(link.source);
        const target = byId.get(link.target);
        if (!source || !target || source === target) return null;
        const highlighted = selected?.id === source.id || selected?.id === target.id;
        const ends = { x1: source.x, y1: source.y, x2: target.x, y2: target.y };
        if (!highlighted) {
          return (
            <Line
              key={i}
              {...ends}
              stroke={T.border}
              strokeWidth={line}
              strokeOpacity={focused ? DIMMED * 2 : 1}
            />
          );
        }
        const [from, to] = selected?.id === source.id ? [source, target] : [target, source];
        return (
          <G key={i}>
            <Line {...ends} stroke={T.accentText} strokeWidth={line * 1.5} strokeOpacity={0.6} />
            {directionArrows(from, to, zoom, T.accentText)}
          </G>
        );
      })}

      {nodes.map((node) => {
        const r = dotRadius(node.connections, zoom);
        const isSelected = selected?.id === node.id;
        const inFocus = !focused || focused.has(node.id);
        return (
          // Dimming is each element's own opacity rather than one on the group: a group opacity
          // below 1 makes Android render that group through an offscreen layer, and with one group
          // per node a selection would turn every redraw into sixty layer allocations.
          <G key={node.id}>
            {isSelected ? (
              <Circle cx={node.x} cy={node.y} r={r + 6 * line} fill={T.accentSoft} />
            ) : null}
            <Circle
              cx={node.x}
              cy={node.y}
              r={r}
              fill={isSelected ? T.accent : focused && inFocus ? T.accentText : T.outline}
              fillOpacity={inFocus ? 1 : DIMMED}
            />
            {labeled.has(node.id) ? (
              <SvgText
                x={node.x}
                y={node.y + r + (LABEL_GAP + LABEL_SIZE) * line}
                textAnchor="middle"
                fontFamily={FAMILY}
                fontSize={LABEL_SIZE * line}
                fontWeight={isSelected ? FONT.semibold : FONT.regular}
                fill={T.text}
              >
                {shortLabel(node.label)}
              </SvgText>
            ) : null}
          </G>
        );
      })}
    </>
  );
});
