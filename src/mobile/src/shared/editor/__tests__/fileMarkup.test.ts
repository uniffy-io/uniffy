import { describe, expect, it } from "vitest";
import { mediaMarkup } from "@shared/editor/fileMarkup";
import { findPieces } from "@shared/mentions/pieces";
import { parseMarkdown } from "@shared/markdown/parseMarkdown";

describe("the markup of a file", () => {
  it.each([
    ["IMG_2024.jpg", "IMG_2024.jpg"],
    ["_x.png", "\\_x.png"],
    ["a*b[c]d(1).png", "a\\*b\\[c\\]d(1).png"],
    ["~x~ `q` <b> &amp; & a\\_b.png", "\\~x\\~ \\`q\\` \\<b> \\&amp; & a\\\\\\_b.png"],
    ["a|b!.png", "a|b!.png"],
    ["1000", ""],
  ])("describes the picture %s as the web editor does", (name, description) => {
    const source = mediaMarkup("picture", "ORG", "ID", name);
    expect(source).toBe(`![${description}](/api/files/ORG/ID)`);
    expect(parseMarkdown(source, "space")).toEqual([
      {
        type: "media",
        media: { kind: "picture", url: "/api/files/ORG/ID", title: description && name },
      },
    ]);
  });

  it("writes a video and a sound with their names, brackets replaced", () => {
    expect(mediaMarkup("video", "ORG", "ID", "a [1].mp4")).toBe(
      "[[[video|/api/media/ORG/ID|a \uFF3B1\uFF3D.mp4]]]",
    );
    const sound = mediaMarkup("audio", "ORG", "ID", "note.m4a");
    expect(sound).toBe("[[[audio|/api/media/ORG/ID|note.m4a]]]");
    expect(findPieces(sound)).toMatchObject([{ kind: "audio", shown: "note.m4a" }]);
  });
});
