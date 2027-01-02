import { expect, it } from "vitest";
import { draftWords, withDraft, type NewNote } from "@features/notes/newNoteDrafts";

const SHOPPING: NewNote = { title: "Shopping", content: "Sugar\n\nMilk", files: ["f1"] };

it("shows a kept note with its title above the text", () => {
  expect(draftWords(SHOPPING)).toBe("Shopping\n\nSugar\n\nMilk");
  expect(draftWords({ ...SHOPPING, title: " " })).toBe("Sugar\n\nMilk");
});

it("joins a kept note with what is written", () => {
  const empty = { title: "", content: "", files: [] };
  expect(withDraft(empty, SHOPPING)).toEqual({ whole: SHOPPING, added: SHOPPING.content });
  expect(withDraft({ title: "Trip", content: "Tent\n", files: ["f2"] }, SHOPPING)).toEqual({
    whole: {
      title: "Trip",
      content: "Tent\n\nShopping\n\nSugar\n\nMilk",
      files: ["f2", "f1"],
    },
    added: "\n\nShopping\n\nSugar\n\nMilk",
  });
});
