// Mention format: [[[label|urn:uniffy:content:TYPE:uuid]]]

export interface ParsedMention {
  label: string;
  urn: string;
}

/** Label and URN of each mention. A table cell holds the pipe escaped, so both forms match.
 *  For `matchAll`, `replace` and `split` only: `exec` and `test` keep a position between calls. */
export const MENTION_PATTERN = /\[\[\[([^[\]|]+?)\\?\|([^\]]+)\]\]\]/g;

const LABEL_UNSAFE = /[[\]|\\]+/g;

/** Strip the characters that would let a label escape its slot.
 *  The stored label is display fallback only (chips render the resolved live
 *  title), so the strip is invisible to users while making it impossible for
 *  an attacker-controlled title to mint mentions its author never wrote.
 *  Every `[[[label|urn]]]` writer routes labels through here. */
export function sanitizeMentionLabel(label: string): string {
  const cleaned = (label ?? "").replace(LABEL_UNSAFE, " ").replace(/\s+/g, " ").trim();
  return cleaned || "mention";
}

/** Returns mentions deduplicated by URN. */
export function extractMentionsFromMarkdown(markdown: string): ParsedMention[] {
  const mentions = Array.from(markdown.matchAll(MENTION_PATTERN), ([, label, urn]) => ({
    label,
    urn,
  }));

  return mentions.filter(
    (mention, index, self) => self.findIndex((m) => m.urn === mention.urn) === index,
  );
}

/** Short label like "note:abcd1234" for URNs missing a display label. */
export function extractFallbackLabel(urn: string): string {
  const parts = urn.split(":");
  const type = parts[3]?.toLowerCase() || "item";
  const id = parts[4]?.slice(0, 8) || "";
  return `${type}:${id}`;
}
