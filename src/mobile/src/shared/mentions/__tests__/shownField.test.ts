import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createShownField, type ShownField } from "@shared/mentions/shownField";
import { NO_TEXT, showSource, sourceOf } from "@shared/mentions/shownText";

const NOTE_1 = "[[[Notes|urn:uniffy:content:NOTE:ID-1]]]";
const NOTE_2 = "[[[Notes|urn:uniffy:content:NOTE:ID-2]]]";
const end = (field: ShownField) => {
  const at = field.current().text.length;
  return { start: at, end: at };
};
const type = (field: ShownField, text: string) => sourceOf(field.type(text, end(field)));

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

it("brings a mention back when a keyboard takes letters out and puts them in again", () => {
  const field = createShownField(`see ${NOTE_1}`);
  expect(type(field, "see @Note")).toBe("see @Note");
  expect(type(field, "see @Notes")).toBe(`see ${NOTE_1}`);
  expect(type(field, "")).toBe("");
  expect(type(field, "see @Notes")).toBe(`see ${NOTE_1}`);
});

it("leaves a name that is typed anew as plain text", () => {
  const field = createShownField(NOTE_1);
  type(field, "");
  for (let length = 1; length < 6; length += 1) type(field, "@Notes".slice(0, length));
  expect(type(field, "@Notes")).toBe("@Notes");
});

it("does not bring back a source that others replaced", () => {
  const field = createShownField(NOTE_1);
  type(field, "@Note");
  field.merge(showSource(NOTE_2));
  expect(type(field, "@Notes!")).toBe(`${NOTE_2}!`);
});

it("takes over a new target that is shown under the same name", () => {
  const field = createShownField(NOTE_1);
  field.merge(showSource(NOTE_2));
  expect(type(field, "@Notes!")).toBe(`${NOTE_2}!`);
});

it("follows a key that was pressed before a merge was shown", () => {
  const field = createShownField("hello");
  field.merge(showSource(`${NOTE_1} hello`));
  expect(type(field, "hello!")).toBe("hello!");
  field.merge(showSource(`${NOTE_1} hello!`));
  expect(type(field, "@Notes hello!?")).toBe(`${NOTE_1} hello!?`);
});

it("tells a key in the merged text from one that was pressed before the merge was shown", () => {
  const caret = (at: number) => ({ start: at, end: at });
  const field = createShownField("hello");
  field.merge(showSource("hello big world"), caret(5));
  const merged = field.current();
  field.type("hello x", { start: 6, end: 15 }, 7);
  expect(field.origin()).toBe(merged);

  const before = field.current();
  field.merge(showSource("hello you x"), caret(7));
  field.merge(showSource("hello all of you x"), caret(11));
  expect(field.type("hello xy", caret(18), 8).text).toBe("hello xy");
  expect(field.origin()).toBe(before);
});

it("keeps what others wrote when the input repeats its text from before", () => {
  const field = createShownField("hello");
  field.merge(showSource("hello there"));
  expect(type(field, "hello")).toBe("hello there");
  expect(type(field, "hello!")).toBe("hello!");
  field.merge(showSource("hello! there"));
  vi.advanceTimersByTime(1000);
  expect(type(field, "hello!")).toBe("hello!");
});

it("puts a text back before what was typed since, a late key as well", () => {
  const field = createShownField(`for ${NOTE_1}`);
  const sent = field.current();
  field.show(NO_TEXT);
  type(field, "ne");
  field.giveBack(sent);
  expect(type(field, "nex")).toBe(`for ${NOTE_1}\nnex`);
  expect(type(field, "next")).toBe(`for ${NOTE_1}\nnext`);
  vi.advanceTimersByTime(1000);
  expect(type(field, "for @Notes\nnext!")).toBe(`for ${NOTE_1}\nnext!`);
  expect(type(field, "n")).toBe("n");
});
