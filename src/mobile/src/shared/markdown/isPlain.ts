// Nothing of this has a meaning in Markdown, as long as a letter begins the line.
const PLAIN = String.raw`\p{L}\p{M}\p{N},.;:?!'"()%+=\u2013\u2014\u2018-\u201e\u2026\-`;
const PLAIN_LINE = new RegExp(`^(?!.*www\\.)\\p{L}(?:[${PLAIN} ]*[${PLAIN}])?$`, "iu");

/**
 * Whether a part of a text is one paragraph of plain sentences. Most of a long text is, and it is
 * there much sooner without the parser.
 */
export const isPlain = (part: string): boolean =>
  part.split("\n").every((line) => PLAIN_LINE.test(line));
