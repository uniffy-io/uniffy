const BLANK = /^[ \t]*$/;
const LIST_ITEM = /^ {0,3}(?:[-*+]|\d{1,9}[.)])(?:[ \t]|$)/;
const FENCE = /^(?:(`{3,})[^`]*|(~{3,}).*)$/;
const INNER_FENCE = /^(?:[ \t>]|(?:[-*+]|\d{1,9}[.)])[ \t])+(?:`{3,}|~{3,})/;
const INNER_MATH = /^(?:[ \t>]|(?:[-*+]|\d{1,9}[.)])[ \t])+\$\$[ \t]*$/;
const MATH_START = /^\$\$(?!.*\$\$)/;
const MATH_END = /\$\$[ \t]*$/;

// Definitions of links and footnotes change text anywhere.
const DEFINITION = /\[(?:\\.|[^\]\\])+\]:/;
// HTML that can go on after an empty line, or that takes the lines right below it.
const OPEN_HTML = /<(?:pre|script|style|textarea)\b|<\?|<![A-Z[]|<!--(?![^\n]*-->)/i;
const HTML_LINE = /^ {0,3}<[a-z/!]/i;
const HTML_BLOCK = /^ {0,3}<[a-z/!][^\n]*\n[ \t]*\S/im;

function endOfFence(lines: readonly string[], start: number, mark: string): number {
  const end = new RegExp(`^ {0,3}${mark[0]}{${mark.length},}[ \\t]*$`);
  for (let i = start + 1; i < lines.length; i++) if (end.test(lines[i])) return i;
  return lines.length;
}

export const hasDefinitions = (text: string): boolean => DEFINITION.test(text);

/**
 * Cuts a text into parts that mean the same alone as together, so an edit costs the parse of one
 * part. Where that is not certain, the rest of the text stays one part.
 */
export function splitMarkdown(text: string): string[] {
  return hasDefinitions(text) ? [text] : cutMarkdown(text);
}

/** The same for a text with definitions. Its parts only mean the same in one run of the parser. */
export function cutMarkdown(text: string): string[] {
  if (OPEN_HTML.test(text) || HTML_BLOCK.test(text)) return [text];
  const lines = text.split("\n");
  const parts: string[] = [];
  let start = 0;
  let afterBlank = false;
  let inList = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (BLANK.test(line)) {
      afterBlank = true;
      continue;
    }
    const item = LIST_ITEM.test(line);
    if (afterBlank && /^[^ \t]/.test(line) && !(inList && item)) {
      parts.push(lines.slice(start, i).join("\n"));
      start = i;
      inList = false;
    }
    // Whether a tag right below an item belongs to it depends on what follows.
    if (inList && !afterBlank && HTML_LINE.test(line)) break;
    afterBlank = false;
    inList ||= item;
    // A fence inside of a list or quote also ends with it, which only the parser can tell.
    if (INNER_FENCE.test(line) || INNER_MATH.test(line)) break;
    const fence = FENCE.exec(line);
    if (fence) {
      i = endOfFence(lines, i, fence[1] ?? fence[2]);
    } else if (MATH_START.test(line)) {
      const end = lines.findIndex((other, at) => at > i && MATH_END.test(other));
      if (end > 0) i = end;
    }
  }
  parts.push(lines.slice(start).join("\n"));
  return parts
    .map((part) => part.replace(/(?:\n[ \t]*)+$/, ""))
    .filter((part) => !BLANK.test(part));
}
