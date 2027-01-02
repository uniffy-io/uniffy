import { describe, expect, it } from "vitest";
import { formulaText, formulaWords } from "@shared/markdown/formulaWords";

const r = String.raw;

describe("formulaWords", () => {
  it.each([
    ["E=mc^2", "E = mc²"],
    ["a_1 + b_{12}", "a₁ + b₁₂"],
    [r`x^{-1}`, "x⁻¹"],
    [r`-x + (-3)`, "−x + (−3)"],
    [r`\alpha \le \beta`, "α ≤ β"],
    [r`\frac{1}{2}`, "1/2"],
    [r`\frac{a+b}{2c}`, "(a + b)/(2c)"],
    [r`\sqrt{x}`, "√x"],
    [r`\sqrt{x^2+y^2}`, "√(x² + y²)"],
    [r`\sqrt[3]{8}`, "³√8"],
    [r`\sum_{i=1}^{n} x_i`, "∑ᵢ₌₁ⁿ xᵢ"],
    [r`\int_0^1 f(x)\,dx`, "∫₀¹ f(x) dx"],
    [r`2\sin x + \log_2 n`, "2 sin x + log₂ n"],
    [r`\sin^2\theta`, "sin² θ"],
    [r`O(n \log n)`, "O(n log n)"],
    [r`f: \mathbb{R} \to \mathbb{R}`, "f: ℝ → ℝ"],
    [r`P(A \mid B)`, "P(A ∣ B)"],
    [r`\left(\frac{x}{y}\right)^2`, "(x/y)²"],
    [r`90^\circ`, "90°"],
    [r`x_{max} + y_{big}`, "xₘₐₓ + y_(big)"],
    [r`e^{q}`, "e^q"],
    [r`\text{price} = 5\%`, "price = 5%"],
    [r`\hat{x}, \bar{y}`, "x\u0302, y\u0304"],
    [r`\operatorname{rank} A`, "rank A"],
    [r`\{1, 2, \dots, n\}`, "{1, 2, …, n}"],
  ])("reads %s", (tex, words) => {
    expect(formulaText(tex)).toBe(words);
  });

  it("slants the names of values and nothing else", () => {
    expect(formulaWords(r`2\sin x`)).toEqual([
      { text: "2 sin ", slanted: false },
      { text: "x", slanted: true },
    ]);
  });

  it("has no words for an error and for what needs more than a line", () => {
    for (const tex of [
      "",
      r`\frac{1}{`,
      "a}",
      r`\nothing`,
      "x^",
      r`\begin{matrix}a\end{matrix}`,
      "a & b",
      r`a \\ b`,
      r`\binom{n}{k}`,
      r`\constructor`,
    ]) {
      expect(formulaWords(tex), tex).toBeNull();
    }
    expect(formulaText(r`\nothing`)).toBe(r`\nothing`);
  });
});
