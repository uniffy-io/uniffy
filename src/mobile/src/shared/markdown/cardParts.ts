import type { Inline } from "@shared/markdown/markdownTree";
import { trimWords } from "@shared/markdown/parseMarkdown";
import type { TextMention } from "@shared/mentions/mentionText";

export type CardPart = { type: "words"; words: Inline[] } | ({ type: "card" } & TextMention);

/** The mention a paragraph consists of. Null for a sentence. */
export function loneMention(words: readonly Inline[]): TextMention | null {
  const [word] = words;
  if (words.length !== 1) return null;
  if (word.type === "mention") return word;
  return word.type === "strong" || word.type === "emphasis" ? loneMention(word.children) : null;
}

function cut(words: readonly Inline[], isCard: (urn: string) => boolean): CardPart[] {
  const parts: CardPart[] = [];
  const add = (word: Inline) => {
    const last = parts.at(-1);
    if (last?.type === "words") last.words.push(word);
    else parts.push({ type: "words", words: [word] });
  };
  for (const word of words) {
    if (word.type === "mention" && isCard(word.urn)) {
      parts.push({ type: "card", urn: word.urn, label: word.label });
    } else if ("children" in word) {
      for (const part of cut(word.children, isCard)) {
        if (part.type === "card") parts.push(part);
        else add({ ...word, children: part.words });
      }
    } else add(word);
  }
  return parts;
}

// The full stop after a card would stand on a line of its own.
const ONLY_MARKS = /^[\s.,;:!?)\]}"'\u2019\u201d]*$/;

/** The words of a paragraph, cut around the mentions that are cards. */
export function cutAtCards(words: readonly Inline[], isCard: (urn: string) => boolean): CardPart[] {
  return cut(words, isCard).flatMap((part): CardPart[] => {
    if (part.type === "card") return [part];
    const rest = trimWords(part.words);
    const empty = rest.every((word) => word.type === "text" && ONLY_MARKS.test(word.text));
    return empty ? [] : [{ type: "words", words: rest }];
  });
}
