import { describe, expect, it } from "vitest";
import { drawFormula } from "@shared/markdown/formulaDrawing";
import type { FormulaDrawing } from "@shared/markdown/formulaDrawing";

/** Every point of a path, the corners of its curves included. */
function extentOf({ path }: FormulaDrawing) {
  const xs: number[] = [];
  const ys: number[] = [];
  for (const [, command, values] of path.matchAll(/([A-Z])([^A-Z]*)/g)) {
    (values.match(/-?\d+/g) ?? []).map(Number).forEach((value, i) => {
      if (command === "V" || (command !== "H" && i % 2)) ys.push(value);
      else xs.push(value);
    });
  }
  return {
    left: Math.min(...xs),
    right: Math.max(...xs),
    top: Math.min(...ys),
    bottom: Math.max(...ys),
  };
}

const SAMPLES = [
  "E = mc^2",
  String.raw`\int_0^\infty e^{-x^2}\,dx = \frac{\sqrt{\pi}}{2}`,
  String.raw`\begin{pmatrix} a & b \\ c & d \\ e & f \\ g & h \end{pmatrix}`,
  String.raw`\left\{\begin{array}{c|c} a & b \\ c & d \\ e & f \\ g & h \end{array}\right.`,
  String.raw`\overbrace{a + b + c + d + e + f}^{n}`,
  String.raw`\sqrt{\frac{\frac ab}{\frac{c}{\frac{d}{e}}}}`,
  String.raw`\boxed{\cancel{x} \coloneqq \boldsymbol{y}}`,
];

describe("drawFormula", () => {
  it.each(SAMPLES)("draws %s inside of its own size", (tex) => {
    const drawing = drawFormula(tex) as FormulaDrawing;
    const { left, right, top, bottom } = extentOf(drawing);
    expect(drawing.path).not.toContain("NaN");
    // A slanted letter may lean out a little.
    const slack = 80;
    expect(left).toBeGreaterThanOrEqual(drawing.left - slack);
    expect(right).toBeLessThanOrEqual(drawing.left + drawing.width + slack);
    expect(top).toBeGreaterThanOrEqual(drawing.top - slack);
    expect(bottom).toBeLessThanOrEqual(drawing.top + drawing.height + slack);
    expect(bottom - top).toBeGreaterThan(drawing.height * 0.6);
  });

  it("stands upright", () => {
    const over = drawFormula(String.raw`\overline{x}`) as FormulaDrawing;
    const under = drawFormula(String.raw`\underline{x}`) as FormulaDrawing;
    expect(extentOf(over).bottom).toBeLessThan(extentOf(under).bottom);
  });

  it("gives letters without a shape a place of their own", () => {
    const { letters } = drawFormula(String.raw`\text{Имя}`) as FormulaDrawing;
    expect(letters.map(({ text }) => text)).toEqual(["И", "м", "я"]);
    expect(letters[0].x).toBeLessThan(letters[1].x);
    expect(letters[0].size).toBeGreaterThan(500);
  });

  it("draws rows, numbers and names of equations", () => {
    const row = drawFormula("a = b") as FormulaDrawing;
    const rows = drawFormula(String.raw`a = b \\ c = d`) as FormulaDrawing;
    expect(rows.height).toBeGreaterThan(row.height * 1.5);
    const numbered = drawFormula(String.raw`a = b \label{one} \tag{1}`) as FormulaDrawing;
    expect(numbered.width).toBeGreaterThan(row.width);
  });

  it("gives nothing for a formula with an error", () => {
    for (const tex of ["", String.raw`\frac{1}{`, String.raw`\nothing{x}`, "x^2^3", "}"]) {
      expect(drawFormula(tex), tex).toBeNull();
    }
  });

  it("keeps what one text writes away from the next one", () => {
    expect(drawFormula(String.raw`\newcommand{\x}{y} \x`)).toBeNull();
    expect(drawFormula(String.raw`\def\x{y} \x`)).toBeNull();
    expect(drawFormula(String.raw`\DeclareMathOperator{\frac}{x} \frac`)).toBeNull();
    expect(drawFormula(String.raw`\DeclarePairedDelimiter{\sum}{|}{|} \sum`)).toBeNull();
    expect(drawFormula(String.raw`\frac{1}{2}`)).not.toBeNull();
    expect(drawFormula("x".repeat(5000))).toBeNull();
  });
});
