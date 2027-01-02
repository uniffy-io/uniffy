import React from "react";
import Svg, { Circle, Rect } from "react-native-svg";
import { Flag } from "phosphor-react-native";
import { useTheme } from "@shared/hooks/useTheme";
import { withAlpha } from "@theme/colorUtils";
import { readableTint } from "@theme/contrast";
import type { PlainSelectOption } from "@features/projects/projectsSerializer";

// Keyed on the option id, not the label: labels are renameable, so matching on text would drop the
// shape the moment a project calls High something else.
const BARS: Readonly<Record<string, number>> = {
  priority_low: 1,
  priority_medium: 2,
  priority_high: 3,
};
const URGENT = "priority_urgent";
const EMPTY_BAR = 0.3;

/** Rising bars for a priority, an exclamation mark for urgent, a flag for one people added. */
export const PriorityGlyph = React.memo(function PriorityGlyph({
  priority,
  size = 16,
}: {
  priority: PlainSelectOption | undefined;
  size?: number;
}) {
  const T = useTheme();
  if (!priority) return <Flag size={size} color={T.textDim} />;
  const ink = readableTint(priority.color, T).fg;
  if (priority.id === URGENT) {
    return (
      <Svg width={size} height={size} viewBox="0 0 16 16">
        <Rect x={1} y={1} width={14} height={14} rx={4} fill={ink} />
        <Rect x={7} y={4} width={2} height={5} rx={1} fill={T.pageBg} />
        <Circle cx={8} cy={11.5} r={1.2} fill={T.pageBg} />
      </Svg>
    );
  }
  const filled = BARS[priority.id];
  if (!filled) return <Flag size={size} color={ink} weight="fill" />;
  return (
    <Svg width={size} height={size} viewBox="0 0 16 16">
      {[1, 2, 3].map((bar) => (
        <Rect
          key={bar}
          x={1.5 + (bar - 1) * 5}
          y={13.5 - bar * 3.6}
          width={3}
          height={bar * 3.6}
          rx={1}
          fill={bar <= filled ? ink : withAlpha(ink, EMPTY_BAR)}
        />
      ))}
    </Svg>
  );
});
