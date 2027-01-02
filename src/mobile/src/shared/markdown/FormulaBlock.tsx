import React, { useMemo } from "react";
import { PixelRatio, StyleSheet, View, useWindowDimensions } from "react-native";
import Svg, { Path, Text as SvgText } from "react-native-svg";
import { onAuthBoundary } from "@core/auth/sessionEvents";
import { useFills } from "@shared/components/surfaceLevel";
import { useTheme } from "@shared/hooks/useTheme";
import { CodeBlock } from "@shared/markdown/CodeBlock";
import type { FormulaDrawing } from "@shared/markdown/formulaDrawing";
import { formulaText } from "@shared/markdown/formulaWords";
import { useMarkdownLook } from "@shared/markdown/markdownLook";
import { SidewaysScroll } from "@shared/markdown/SidewaysScroll";
import { SPACE } from "@theme/tokens";
import { TYPE } from "@theme/typography";

// Loaded with the first formula on screen, since the letters of formulas are a large file.
const engine = () =>
  require("@shared/markdown/formulaDrawing") as typeof import("@shared/markdown/formulaDrawing");

const UNITS = 1000;
/** Letters of formulas are smaller than those of the system at the same size. */
const SIZE = TYPE.body.fontSize * 1.2;
/** A slanted letter leans out of its own width. */
const LEAN = 80;
// A drawing is one bitmap of its full size.
const LARGEST_BYTES = 24_000_000;

const REMEMBERED = 200;
const remembered = new Map<string, FormulaDrawing | null>();
onAuthBoundary(() => remembered.clear());

function drawingOf(tex: string): FormulaDrawing | null {
  const known = remembered.get(tex);
  if (known !== undefined) return known;
  const drawing = engine().drawFormula(tex);
  remembered.set(tex, drawing);
  if (remembered.size > REMEMBERED) remembered.delete(remembered.keys().next().value as string);
  return drawing;
}

/** A formula on lines of its own. One with an error shows its source. */
export const FormulaBlock = React.memo(function FormulaBlock({ text }: { text: string }) {
  const T = useTheme();
  const fills = useFills();
  const { quoted } = useMarkdownLook();
  const { fontScale } = useWindowDimensions();
  const drawing = useMemo(() => drawingOf(text), [text]);
  const scale = (SIZE * fontScale) / UNITS;
  const width = drawing ? (drawing.width + 2 * LEAN) * scale : 0;
  const height = drawing ? drawing.height * scale : 0;
  if (!drawing || 4 * width * height * PixelRatio.get() ** 2 > LARGEST_BYTES) {
    return <CodeBlock text={text} caption="Formula" />;
  }
  const color = quoted ? T.textDim : T.text;
  return (
    <SidewaysScroll behind={fills.background} contentStyle={styles.middle}>
      <View accessible accessibilityRole="image" accessibilityLabel={formulaText(text)}>
        {/* react-native-svg paints a path that is swapped in place black. */}
        <Svg
          key={text}
          width={width}
          height={height}
          viewBox={`${drawing.left - LEAN} ${drawing.top} ${drawing.width + 2 * LEAN} ${drawing.height}`}
        >
          <Path d={drawing.path} fill={color} />
          {drawing.letters.map((letter, i) => (
            <SvgText
              key={i}
              x={letter.x}
              y={letter.y}
              fontSize={letter.size}
              fill={color}
              textAnchor="middle"
            >
              {letter.text}
            </SvgText>
          ))}
        </Svg>
      </View>
    </SidewaysScroll>
  );
});

const styles = StyleSheet.create({
  middle: { flexGrow: 1, justifyContent: "center", paddingVertical: SPACE.xs },
});
