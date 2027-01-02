import { expect, it } from "vitest";
import { placeAhead } from "@shared/editor/placeAhead";

const at = (index: number) => ({ start: index, end: index });

/** Android shows a text and keeps the distance of the cursor to the end. */
const shownAt = (place: { start: number } | null, from: string, to: string) =>
  place && to.length - (from.length - place.start);

it("brings the cursor behind what an answer adds", () => {
  const typed = "- one\n\n\nLast words.";
  const answer = "- one\n- \n\nLast words.";
  const place = placeAhead(at(8), answer.length - typed.length);
  expect(place).toEqual(at(6));
  expect(shownAt(place, typed, answer)).toBe(8);
});

it("keeps a cursor when others write or delete behind it", () => {
  const before = "one two\nthree";
  for (const after of ["one two\nthree four", "one two\n"]) {
    expect(shownAt(placeAhead(at(7), after.length - before.length), before, after)).toBe(7);
  }
});

it("knows no place for a selection, and none in front of the text", () => {
  expect(placeAhead({ start: 2, end: 5 }, 1)).toBeNull();
  expect(placeAhead(at(2), 10)).toBeNull();
});
