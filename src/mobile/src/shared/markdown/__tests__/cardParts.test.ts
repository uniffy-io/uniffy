import { describe, expect, it } from "vitest";
import { cutAtCards, loneMention } from "@shared/markdown/cardParts";
import { plainText } from "@shared/markdown/markdownTree";
import type { Inline } from "@shared/markdown/markdownTree";
import { parseMarkdown } from "@shared/markdown/parseMarkdown";

const note = (id: string) => `[[[Note ${id}|urn:uniffy:content:NOTE:${id}]]]`;
const wordsOf = (text: string, lineBreaks: "space" | "line" = "space"): Inline[] => {
  const [block] = parseMarkdown(text, lineBreaks);
  if (block.type === "list") {
    const [first] = block.items[0].children;
    return first.type === "paragraph" ? first.children : [];
  }
  return block.type === "paragraph" ? block.children : [];
};
const cut = (text: string, ...cards: string[]) =>
  cutAtCards(wordsOf(text), (urn) => cards.some((id) => urn.endsWith(`:${id}`))).map((part) =>
    part.type === "card" ? `[${part.label}]` : plainText(part.words),
  );

describe("loneMention", () => {
  it("is a mention with nothing beside it, in a paragraph or a list item", () => {
    for (const text of [note("a"), `  ${note("a")}  `, `**${note("a")}**`, `- [x] ${note("a")}`]) {
      expect(loneMention(wordsOf(text))?.urn).toBe("urn:uniffy:content:NOTE:a");
    }
  });

  it("is none inside of a sentence, beside another one or on a line of a longer paragraph", () => {
    expect(loneMention(wordsOf(`See ${note("a")}`))).toBeNull();
    expect(loneMention(wordsOf(`${note("a")}.`))).toBeNull();
    expect(loneMention(wordsOf(`${note("a")} ${note("b")}`))).toBeNull();
    expect(loneMention(wordsOf(`Look\n${note("a")}`, "line"))).toBeNull();
  });
});

describe("cutAtCards", () => {
  it("is text, card, text", () => {
    expect(cut(`Read ${note("a")} and ${note("b")} today.`, "a")).toEqual([
      "Read",
      "[Note a]",
      "and Note b today.",
    ]);
  });

  it("leaves no line with a full stop alone", () => {
    expect(cut(`Read ${note("a")}.`, "a")).toEqual(["Read", "[Note a]"]);
    expect(cut(`${note("a")}, ${note("b")}!`, "a", "b")).toEqual(["[Note a]", "[Note b]"]);
  });

  it("keeps bold on both sides of a card", () => {
    const parts = cutAtCards(wordsOf(`**Read ${note("a")} now** please`), () => true);
    expect(parts).toHaveLength(3);
    expect(parts[0]).toMatchObject({ words: [{ type: "strong" }] });
    expect(parts[2]).toMatchObject({ words: [{ type: "strong" }, { type: "text" }] });
  });
});
