import { headingsOf, mentionsOf } from "@shared/markdown/markdownTree";
import type { Heading } from "@shared/markdown/markdownTree";
import { parseMarkdown } from "@shared/markdown/parseMarkdown";

export interface OutgoingMention {
  label: string;
  urn: string;
}

/** In the order in which `MarkdownRenderer` reports their places. */
export function parseHeadings(content: string): Heading[] {
  return headingsOf(parseMarkdown(content, "space"));
}

/**
 * The body without a first heading that only repeats the title, which the page already shows
 * above it.
 */
export function bodyBelowTitle(content: string, title: string): string {
  const heading = content.match(/^\s*#{1,6}[ \t]+(\S.*?)[ \t]*(?:\r?\n|$)/);
  if (!heading || heading[1].trim().toLowerCase() !== title.trim().toLowerCase()) return content;
  return content.slice(heading[0].length).replace(/^(?:[ \t]*\r?\n)+/, "");
}

export function parseOutgoingMentions(content: string): OutgoingMention[] {
  return mentionsOf(parseMarkdown(content, "space"));
}
