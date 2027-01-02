import { mentionsAsWords } from "@shared/mentions/mentionText";

/** A message on one line, as it reads: without markup and with the names of its mentions. */
export function messagePreview(content: string): string {
  return mentionsAsWords(content)
    .replace(/```[^\n`]*\n?/g, " ")
    .replace(/^\s*(?:[-*+]\s+\[[ xX]\]|[-*+]|\d+\.|#{1,6}|>)\s+/gm, "")
    .replace(/^\s*\|?(?:\s*:?-{3,}:?\s*\|)+\s*$/gm, "")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/(\*\*\*|\*\*|~~|`)(.+?)\1/g, "$2")
    .replace(/\|/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}
