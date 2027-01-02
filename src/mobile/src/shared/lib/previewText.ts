import { mentionsAsWords } from "@shared/mentions/mentionText";

/** The words of a Markdown text on one line, with the names of its mentions. */
export function stripMarkdown(markdown: string): string {
  return mentionsAsWords(markdown)
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/`{1,3}([^`]*)`{1,3}/g, "$1")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/^>\s+/gm, "")
    .replace(/^[-*+]\s+/gm, "")
    .replace(/^\d+\.\s+/gm, "")
    .replace(/(\*\*|__)(.*?)\1/g, "$2")
    .replace(/(\*|_)(.*?)\1/g, "$2")
    .replace(/~~(.*?)~~/g, "$1")
    .replace(/\r?\n+/g, " ")
    .trim();
}

/** Headings name what follows, and a table without its columns is a row of stray words. */
const NO_SENTENCE = /^\s*(?:#{1,6}\s|\||```|:?-{3,}:?\s*(?:\||$))/;

function sentencesOf(source: string): string {
  // Some sources come as one line already, where nothing tells a heading from its text.
  if (!source.trim().includes("\n")) return source;
  return source
    .split("\n")
    .filter((line) => !NO_SENTENCE.test(line))
    .join("\n");
}

/**
 * One line of plain text for the second line of a row, empty for a text of headings and tables
 * only. The source can be cut to a length, so a mention or a mark may have lost its end. Notes
 * often repeat their title, and that is left out.
 */
export function previewText(source: string, title = ""): string {
  const plain = stripMarkdown(sentencesOf(source))
    .replace(/<[^<>]*>/g, " ")
    .replace(/\|?(?:\s*:?-{3,}:?\s*\|?)+/g, " ")
    .replace(/\*\*|__|~~|`|\|/g, " ")
    .replace(/(^|\s)(?:#{1,6}|[-*+]|\[[ xX]\])(?=\s)/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  const heading = title.trim();
  if (heading && plain.toLowerCase().startsWith(heading.toLowerCase())) {
    const rest = plain.slice(heading.length);
    if (rest === "" || startsSentence(rest)) return rest.replace(/^[\s.:,]+/, "");
  }
  return plain;
}

/** Whether the text after the title stands alone, and does not go on with the same sentence. */
function startsSentence(rest: string): boolean {
  const next = /^([\s.:,]+)(\S?)/.exec(rest);
  if (!next) return false;
  return /[.:]/.test(next[1]) || next[2] !== next[2].toLowerCase() || /\d/.test(next[2]);
}
