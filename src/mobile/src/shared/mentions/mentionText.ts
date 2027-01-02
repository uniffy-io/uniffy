import { urnTypeOf } from "@shared/lib/contentTypes";
import { isBroadcastUrn } from "@shared/mentions/broadcastMentions";
import { deletedName, mentionName, privateName } from "@shared/mentions/mentionFacts";
import { sanitizeMentionLabel } from "@shared/mentions/mentionLabel";
import type { MentionState } from "@shared/mentions/mentionState";
import { findPieces } from "@shared/mentions/pieces";
import type { SourcePiece } from "@shared/mentions/pieces";

// A cell of a table writes the line between label and target with a backslash.
const MENTION_RE = /\[\[\[([^[\]|\\]+)\\?\|(urn:uniffy:[^\]]+)\]\]\]/g;
// The server cuts a preview at a length, sometimes in the middle of a mention.
const CUT_MENTION_RE = /\[\[\[([^[\]|]*)(?:\|([^\]]*)\]{0,2})?$/;

const PEOPLE = /^urn:uniffy:(?:content:(?:USER|AGENT|TEAM):|broadcast:)/;

export type TextMention = { urn: string; label: string };

/** Every reference of a text once, in its order. */
export function mentionsIn(text: string): TextMention[] {
  const found = new Map<string, TextMention>();
  for (const [, label, urn] of text.matchAll(MENTION_RE)) {
    if (!found.has(urn)) found.set(urn, { urn, label });
  }
  return [...found.values()];
}

/** References the server can look up. A broadcast like `@here` is none. */
export function lookedUpUrns(text: string): string[] {
  return mentionsIn(text).flatMap(({ urn }) => (urnTypeOf(urn) ? [urn] : []));
}

/** The same text, where every mention has the name its item has now. */
export function withLiveNames(
  text: string,
  stateOf: (urn: string) => MentionState | undefined,
): string {
  return text.replace(
    MENTION_RE,
    (_, label: string, urn: string) =>
      `[[[${sanitizeMentionLabel(mentionName(urn, label, stateOf(urn)))}|${urn}]]]`,
  );
}

const personName = (label: string) => `@${label.replace(/^@+/, "")}`;

function wordsOf({ kind, shown }: SourcePiece, source: string): string {
  if (kind === "toc") return "";
  if (kind === "tag" || kind === "video" || kind === "audio") return shown;
  return source.replace(MENTION_RE, (_, label: string, urn: string) =>
    PEOPLE.test(urn) ? personName(label) : label,
  );
}

/**
 * Mentions, tags and media as they read on one line: people with an at sign, everything else by its
 * name. Of a cut mention only the name of a person is kept, since nothing can tell whether another
 * item still exists.
 */
export function mentionsAsWords(text: string): string {
  let words = "";
  let at = 0;
  for (const piece of findPieces(text)) {
    words += text.slice(at, piece.start) + wordsOf(piece, text.slice(piece.start, piece.end));
    at = piece.end;
  }
  return (words + text.slice(at)).replace(CUT_MENTION_RE, (_, label: string, urn?: string) =>
    urn && PEOPLE.test(urn) ? personName(label) : "...",
  );
}

/** Words that are quoted outside of their text. They name an item only when its reader may open it. */
export function quotedWords(
  text: string,
  stateOf: (urn: string) => MentionState | undefined,
): string {
  const words = text.replace(MENTION_RE, (_, label: string, urn: string) => {
    if (isBroadcastUrn(urn)) return personName(label);
    const state = stateOf(urn);
    switch (state?.availability) {
      case "available":
        return PEOPLE.test(urn)
          ? personName(mentionName(urn, label, state))
          : mentionName(urn, label, state);
      case "deleted":
        return deletedName(urn);
      case "restricted":
        return privateName(urn);
      default:
        return "...";
    }
  });
  return words.replace(/\s+/g, " ").trim();
}
