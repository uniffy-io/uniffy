import { useEffect, useState } from "react";
import type { CodeRun } from "@shared/markdown/codeColors";

// Loaded with the first code on screen. The start of the app does not wait for its grammars.
const colors = () =>
  require("@shared/markdown/codeColors") as typeof import("@shared/markdown/codeColors");

/** Colors may take this part of the time while code is still coming, one in five. */
const REST = 4;
/** Short code is colored with every step of an answer. */
const SHORT_REST_MS = 100;

type Painted = {
  text: string;
  language: string;
  runs: CodeRun[] | null;
  /** When the next colors may come. */
  again: number;
  rests: boolean;
};

function paint(text: string, language: string): Painted {
  const start = performance.now();
  const runs = language ? colors().colorCode(text, language) : null;
  const end = performance.now();
  const rest = REST * (end - start);
  return { text, language, runs, again: end + rest, rests: rest > SHORT_REST_MS };
}

/**
 * Code as runs of one color. Long code that is still coming gets the colors of its new end a little
 * later, and what has a color keeps it meanwhile.
 */
export function useCodeColors(text: string, language: string): readonly CodeRun[] | null {
  const [painted, setPainted] = useState(() => paint(text, language));
  const { runs, again, rests } = painted;
  const same = painted.text === text && painted.language === language;
  const waits =
    !same &&
    rests &&
    runs !== null &&
    painted.language === language &&
    text.startsWith(painted.text);

  useEffect(() => {
    if (!waits) return;
    const timer = setTimeout(
      () => setPainted(paint(text, language)),
      Math.max(0, again - performance.now()),
    );
    return () => clearTimeout(timer);
  }, [waits, again, text, language]);

  if (same) return runs;
  if (waits) return [...runs, { text: text.slice(painted.text.length), hue: null }];
  const next = paint(text, language);
  setPainted(next);
  return next.runs;
}

/** The name people know a language by, or null when the writer gave none. */
export function nameOfLanguage(language: string): string | null {
  return language ? colors().languageName(language) : null;
}
