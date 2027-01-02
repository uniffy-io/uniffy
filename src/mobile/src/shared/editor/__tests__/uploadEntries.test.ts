import { describe, expect, it } from "vitest";
import {
  entryFor,
  placeUploads,
  signUploads,
  type UploadEntry,
} from "@shared/editor/uploadEntries";
import { createShownField } from "@shared/mentions/shownField";
import { showSource, sourceOf, splice, toSourceIndex } from "@shared/mentions/shownText";

const file = (id: string, mimeType: string) => ({ id, mimeType, name: `${id}.x` });
const entries = (...files: ReturnType<typeof file>[]) =>
  new Map<string, UploadEntry>(
    files.map(({ id, mimeType, name }) => [
      id,
      entryFor({ organizationId: "ORG", fileId: id, name, mimeType }),
    ]),
  );
const known = () => false;

describe("files that are uploaded while a person writes", () => {
  const picture = file("a", "image/png");
  const sound = file("b", "audio/mpeg");
  const plan = file("c", "application/pdf");

  it("go to the cursor in their order and leave what was typed meanwhile", () => {
    const signed = signUploads(showSource("One."), 4, [picture, sound]);
    expect(sourceOf(signed.shown)).toBe("One.");
    const caret = signed.selection.start;
    const typed = splice(signed.shown, caret, caret, " more");
    const selection = { start: caret + 5, end: caret + 5 };
    const first = placeUploads({ shown: typed, selection }, entries(sound), known);
    const last = placeUploads(first, entries(picture, sound), known);
    expect(sourceOf(last.shown)).toBe(
      "One.\n\n![a.x](/api/files/ORG/a)\n\n[[[audio|/api/media/ORG/b|b.x]]]\n\nmore",
    );
    expect(toSourceIndex(last.shown, last.selection.start)).toBe(sourceOf(last.shown).length);
  });

  it("mention a file that the text cannot show", () => {
    const signed = signUploads(showSource("See  now"), 4, [plan]);
    const placed = placeUploads(signed, entries(plan), known);
    expect(sourceOf(placed.shown)).toBe("See [[[c.x|urn:uniffy:content:FILE:c]]] now");
  });

  it("take their sign along when they are called off", () => {
    const signed = signUploads(showSource("One."), 2, [picture]);
    const placed = placeUploads(signed, new Map(), () => true);
    expect(placed.shown).toEqual(showSource("One."));
    expect(placed.selection.start).toBe(2);
  });

  it("come back after a key that was pressed before the field showed them", () => {
    const field = createShownField("One.");
    const signed = signUploads(field.current(), 4, [picture]);
    field.show(signed.shown);
    const before = field.current().text;
    field.merge(placeUploads(signed, entries(picture), known).shown);
    const late = field.type(`${before}x`, { start: before.length, end: before.length });
    const again = placeUploads(
      { shown: late, selection: { start: 0, end: 0 } },
      entries(picture),
      known,
    );
    expect(sourceOf(again.shown)).toBe("One.\n\n![a.x](/api/files/ORG/a)\n\nx");
  });
});
