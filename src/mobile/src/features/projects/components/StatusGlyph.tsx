import React from "react";
import Svg, { Circle, Path } from "react-native-svg";
import { useTheme } from "@shared/hooks/useTheme";
import { readableTint } from "@theme/contrast";
import { statusSemanticOf } from "@features/projects/statusSemantics";
import type { PlainSelectOption } from "@features/projects/projectsSerializer";

type StatusGlyphProps = {
  /** Undefined for a status the project no longer has. */
  status: PlainSelectOption | undefined;
  size?: number;
};

const CENTER = 11;
const HALF = "M11 5.6 A5.4 5.4 0 0 1 11 16.4 Z";
const THREE_QUARTERS = "M11 11 L11 5.6 A5.4 5.4 0 1 1 5.6 11 Z";
const CHECK = "M6.9 11.3 L9.8 14.1 L15.2 8.3";

/**
 * How far a task is, as a shape: empty, half, three quarters, done. People pick the colors, and
 * several statuses of a project can share one, so the color alone would not tell them apart. It is
 * silent for a screen reader, the row around it names the status.
 */
export const StatusGlyph = React.memo(function StatusGlyph({
  status,
  size = 22,
}: StatusGlyphProps) {
  const T = useTheme();
  const ink = readableTint(status?.color, T).fg;
  const step = status ? statusSemanticOf(status) : null;

  return (
    // A swapped path keeps the fill of the previous one, so every shape is its own drawing.
    <Svg key={step ?? "none"} width={size} height={size} viewBox="0 0 22 22">
      {step === "completed" ? (
        <>
          <Circle cx={CENTER} cy={CENTER} r={9.6} fill={ink} />
          <Path
            d={CHECK}
            stroke={T.pageBg}
            strokeWidth={2.2}
            strokeLinecap="round"
            strokeLinejoin="round"
            fill="none"
          />
        </>
      ) : (
        <>
          <Circle cx={CENTER} cy={CENTER} r={8.6} stroke={ink} strokeWidth={2} fill="none" />
          {step === "in_progress" ? <Path d={HALF} fill={ink} /> : null}
          {step === "review" ? <Path d={THREE_QUARTERS} fill={ink} /> : null}
          {step === null ? <Circle cx={CENTER} cy={CENTER} r={2.6} fill={ink} /> : null}
        </>
      )}
    </Svg>
  );
});
