import hljs from "highlight.js/lib/common";
import type { ThemeColors } from "@theme/theme";

export type CodeHue = Extract<
  keyof ThemeColors,
  "textDim" | "group" | "green" | "orange" | "blue" | "cyan" | "pink" | "yellow" | "red"
>;

export type CodeRun = { text: string; hue: CodeHue | null };

// The same words share a color on the web. The part before the first dot names the kind.
const HUES: Readonly<Record<string, CodeHue>> = {
  comment: "textDim",
  quote: "textDim",
  keyword: "group",
  "selector-tag": "group",
  type: "group",
  string: "green",
  regexp: "green",
  char: "green",
  addition: "green",
  number: "orange",
  literal: "orange",
  symbol: "orange",
  bullet: "orange",
  title: "blue",
  section: "blue",
  link: "blue",
  built_in: "cyan",
  name: "cyan",
  variable: "pink",
  "template-variable": "pink",
  attr: "pink",
  attribute: "pink",
  property: "pink",
  meta: "yellow",
  "selector-class": "yellow",
  "selector-id": "yellow",
  "selector-attr": "yellow",
  "selector-pseudo": "yellow",
  deletion: "red",
};
/** Code inside of a string is no string. */
const PLAIN = new Set(["subst", "params"]);

// The screen stands still for the time the colors take.
const LONGEST = 12_000;

function hueOf(scope: string, outer: CodeHue | null): CodeHue | null {
  const kind = scope.split(".")[0];
  if (PLAIN.has(kind) || scope.startsWith("language:")) return null;
  return HUES[kind] ?? outer;
}

/** Collects the runs in place of the HTML that highlight.js writes by default. */
class RunEmitter {
  runs: CodeRun[] = [];
  private hues: (CodeHue | null)[] = [];

  addText(text: string) {
    if (!text) return;
    const hue = this.hues.at(-1) ?? null;
    const last = this.runs.at(-1);
    // White space has no color, so it never ends a run.
    if (last && (last.hue === hue || !text.trim())) last.text += text;
    else if (last && !last.text.trim()) {
      last.text += text;
      last.hue = hue;
    } else this.runs.push({ text, hue });
  }

  openNode(scope: string) {
    this.hues.push(hueOf(scope, this.hues.at(-1) ?? null));
  }

  closeNode() {
    this.hues.pop();
  }

  startScope(scope: string) {
    this.openNode(scope);
  }

  endScope() {
    this.closeNode();
  }

  __addSublanguage(inner: RunEmitter) {
    for (const { text, hue } of inner.runs) {
      this.hues.push(hue);
      this.addText(text);
      this.hues.pop();
    }
  }

  finalize() {
    this.hues = [];
  }

  toHTML() {
    return "";
  }
}

hljs.configure({ __emitter: RunEmitter } as unknown as Parameters<typeof hljs.configure>[0]);

/** The name people know a language by, or null when the writer gave none. */
export function languageName(written: string): string | null {
  const word = written.trim().split(/[\s{,]/)[0];
  if (!word) return null;
  const names = (hljs.getLanguage(word)?.name ?? word)
    .split(",")
    .map((name) => name.replace(/^\s*also\s+|\s+$|^\s+/g, ""));
  return names.find((name) => name.toLowerCase() === word.toLowerCase()) ?? names[0];
}

/** Code as runs of one color, or null for a language nobody knows and for very long code. */
export function colorCode(text: string, written: string): CodeRun[] | null {
  const language = written.trim().split(/[\s{,]/)[0];
  if (!language || text.length > LONGEST || !hljs.getLanguage(language)) return null;
  const result = hljs.highlight(text, { language, ignoreIllegals: true });
  if (result.errorRaised) return null;
  return (result as unknown as { _emitter: RunEmitter })._emitter.runs;
}
