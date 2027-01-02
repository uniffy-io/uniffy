import { liteAdaptor } from "mathjax-full/js/adaptors/liteAdaptor.js";
import type { LiteElement } from "mathjax-full/js/adaptors/lite/Element.js";
import { RegisterHTMLHandler } from "mathjax-full/js/handlers/html.js";
import "mathjax-full/js/input/tex/ams/AmsConfiguration.js";
import "mathjax-full/js/input/tex/base/BaseConfiguration.js";
import "mathjax-full/js/input/tex/boldsymbol/BoldsymbolConfiguration.js";
import "mathjax-full/js/input/tex/braket/BraketConfiguration.js";
import "mathjax-full/js/input/tex/cancel/CancelConfiguration.js";
import "mathjax-full/js/input/tex/color/ColorConfiguration.js";
import "mathjax-full/js/input/tex/mathtools/MathtoolsConfiguration.js";
import { TeX } from "mathjax-full/js/input/tex.js";
import { mathjax } from "mathjax-full/js/mathjax.js";
import { SVG } from "mathjax-full/js/output/svg.js";

/** A formula as one shape. 1000 units are the size of a letter, and y grows downwards. */
export type FormulaDrawing = {
  path: string;
  left: number;
  top: number;
  width: number;
  height: number;
  /** Letters the font of the formulas does not have, such as Cyrillic ones. */
  letters: { text: string; x: number; y: number; size: number }[];
};

const LONGEST = 4000;
const NO_LIMIT = 1_000_000;
/** What the widths of letters without a shape are counted with, in units. */
const LETTER_WIDTH = 600;

// What one text defines would count for every other one.
const DEFINES = /\\(?:Declare|definecolor|mathtoolsset|(?:re)?newtagform|usetagform)/;
const PACKAGES = ["base", "ams", "boldsymbol", "braket", "cancel", "color", "mathtools"];

const adaptor = liteAdaptor();
RegisterHTMLHandler(adaptor);
const page = mathjax.document("", {
  InputJax: new TeX({
    packages: PACKAGES,
    formatError: (_: unknown, error: Error) => {
      throw error;
    },
  }),
  OutputJax: new SVG({ fontCache: "none" }),
});

/** Every move in a drawing is a size and a place, nothing is turned. */
type Move = { scaleX: number; scaleY: number; x: number; y: number };
type Frame = { left: number; top: number; right: number; bottom: number };
type Pen = { move: Move; frame: Frame | null; path: string[]; letters: FormulaDrawing["letters"] };

const numbers = (text: string) => (text.match(/-?[\d.]+(?:e-?\d+)?/g) ?? []).map(Number);

function moved(move: Move, x: number, y: number, scaleX = 1, scaleY = scaleX): Move {
  return {
    scaleX: move.scaleX * scaleX,
    scaleY: move.scaleY * scaleY,
    x: move.x + move.scaleX * x,
    y: move.y + move.scaleY * y,
  };
}

function afterTransform(move: Move, transform: string): Move {
  let result = move;
  for (const [, name, values] of transform.matchAll(/(\w+)\(([^)]*)\)/g)) {
    const [a, b] = numbers(values);
    if (name === "translate") result = moved(result, a, b ?? 0);
    else if (name === "scale") result = moved(result, 0, 0, a, b ?? a);
    else throw new Error(`No formula uses ${name}`);
  }
  return result;
}

const within = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));
const short = (value: number) => String(Math.round(value));

function placeX({ move, frame }: Pen, x: number): string {
  const placed = move.x + move.scaleX * x;
  return short(frame ? within(placed, frame.left, frame.right) : placed);
}

function placeY({ move, frame }: Pen, y: number): string {
  const placed = move.y + move.scaleY * y;
  return short(frame ? within(placed, frame.top, frame.bottom) : placed);
}

function drawPath(pen: Pen, shape: string): void {
  for (const [, command, values] of shape.matchAll(/([A-Z])([^A-Z]*)/gi)) {
    const points = numbers(values);
    if (command === "H") pen.path.push(`H${placeX(pen, points[0])}`);
    else if (command === "V") pen.path.push(`V${placeY(pen, points[0])}`);
    else if ("MLQTZ".includes(command)) {
      const placed = points.map((value, i) => (i % 2 ? placeY(pen, value) : placeX(pen, value)));
      pen.path.push(command + placed.join(" "));
    } else throw new Error(`No formula uses ${command}`);
  }
}

function drawArea(pen: Pen, points: readonly (readonly [number, number])[]): void {
  const corners = points.map(([x, y]) => `${placeX(pen, x)} ${placeY(pen, y)}`);
  pen.path.push(`M${corners.join("L")}Z`);
}

function drawBox(pen: Pen, x: number, y: number, width: number, height: number): void {
  drawArea(pen, [
    [x, y],
    [x + width, y],
    [x + width, y + height],
    [x, y + height],
  ]);
}

function drawLine(pen: Pen, x1: number, y1: number, x2: number, y2: number, line: number): void {
  const length = Math.hypot(x2 - x1, y2 - y1) || 1;
  const across = ((y1 - y2) / length) * (line / 2);
  const along = ((x2 - x1) / length) * (line / 2);
  drawArea(pen, [
    [x1 + across, y1 + along],
    [x2 + across, y2 + along],
    [x2 - across, y2 - along],
    [x1 - across, y1 - along],
  ]);
}

/** A stretched bar is drawn too long and cut to the window of its own small picture. */
function insideWindow(pen: Pen, node: LiteElement): Pen {
  const at = (name: string) => Number(node.attributes[name] ?? 0);
  const [left, top, width, height] = numbers(String(node.attributes.viewBox));
  const outer = moved(pen.move, at("x"), at("y"));
  const sides = [outer.x, outer.x + outer.scaleX * at("width")];
  const ends = [outer.y, outer.y + outer.scaleY * at("height")];
  return {
    ...pen,
    move: moved(moved(outer, 0, 0, at("width") / width, at("height") / height), -left, -top),
    frame: {
      left: Math.min(...sides),
      right: Math.max(...sides),
      top: Math.min(...ends),
      bottom: Math.max(...ends),
    },
  };
}

function draw(outer: Pen, node: LiteElement): void {
  const { kind, attributes, children } = node;
  const at = (name: string) => Number(attributes[name] ?? 0);
  const transform = attributes.transform as string | undefined;
  const pen = transform ? { ...outer, move: afterTransform(outer.move, transform) } : outer;
  switch (kind) {
    case "g":
      for (const child of children) draw(pen, child as LiteElement);
      return;
    case "svg": {
      const inner = insideWindow(pen, node);
      for (const child of children) draw(inner, child as LiteElement);
      return;
    }
    case "path":
      return drawPath(pen, String(attributes.d));
    case "rect": {
      const line = at("stroke-width");
      const [x, y, width, height] = [at("x"), at("y"), at("width"), at("height")];
      if (attributes.fill !== "none") return drawBox(pen, x, y, width, height);
      drawLine(pen, x - line / 2, y, x + width + line / 2, y, line);
      drawLine(pen, x - line / 2, y + height, x + width + line / 2, y + height, line);
      drawLine(pen, x, y, x, y + height, line);
      drawLine(pen, x + width, y, x + width, y + height, line);
      return;
    }
    case "line":
      return drawLine(pen, at("x1"), at("y1"), at("x2"), at("y2"), at("stroke-width"));
    case "text": {
      const size = Number.parseFloat(String(attributes["font-size"])) * Math.abs(pen.move.scaleX);
      const middle = pen.move.x + (pen.move.scaleX * LETTER_WIDTH) / 2;
      const text = adaptor.textContent(node);
      pen.letters.push({ text, x: Math.round(middle), y: Math.round(pen.move.y), size });
      return;
    }
    default:
      throw new Error(`No formula uses ${kind}`);
  }
}

/** Numbers of equations need the width of a page, so they stand right behind the formula. */
function prepared(tex: string): string {
  const body = tex
    .replace(/\\tag\*?\s*\{([^{}]*)\}/g, String.raw`\qquad\text{($1)}`)
    .replace(/\\label\s*\{[^{}]*\}/g, "");
  const rows = body.includes(String.raw`\\`) && !body.includes(String.raw`\begin`);
  return rows ? String.raw`\begin{gathered}${body}\end{gathered}` : body;
}

/** The shape of a formula, or null for one with an error. */
export function drawFormula(tex: string): FormulaDrawing | null {
  if (!tex.trim() || tex.length > LONGEST || DEFINES.test(tex)) return null;
  try {
    const options = { display: true, em: 16, ex: 8, containerWidth: NO_LIMIT };
    const container = page.convert(prepared(tex), options) as LiteElement;
    const picture = adaptor.firstChild(container) as LiteElement;
    const [left, top, width, height] = numbers(String(picture.attributes.viewBox));
    if (!width || !height) return null;
    const pen: Pen = {
      move: { scaleX: 1, scaleY: 1, x: 0, y: 0 },
      frame: null,
      path: [],
      letters: [],
    };
    for (const child of picture.children) draw(pen, child as LiteElement);
    return { path: pen.path.join(""), left, top, width, height, letters: pen.letters };
  } catch {
    return null;
  }
}
