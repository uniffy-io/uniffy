import { describe, expect, it } from "vitest";
import { blockSource, blockText, withBlockText } from "@shared/editor/blockText";
import { isClosed, showClosed } from "@shared/editor/closedBlocks";

const blockOf = (source: string) => {
  const shown = showClosed(source);
  const block = shown.pieces.find(isClosed);
  if (!block) throw new Error("no block");
  return { shown, block };
};
const textOf = (source: string) => blockText(blockOf(source).block)?.text;
const edited = (source: string, text: string) => withBlockText(blockOf(source).block, text);

const PICTURE = "![sea](/api/files/ORG/ID)";

describe("the words of a closed block", () => {
  it("reads and writes the caption of a picture, quotes included", () => {
    const named = `![sea](/api/files/ORG/ID "At \\"the\\" sea")<!--uniffy:image-ratio=0.5-->`;
    expect(textOf(named)).toBe('At "the" sea');
    expect(edited(named, "At $& home")).toBe(
      '![sea](/api/files/ORG/ID "At $& home")<!--uniffy:image-ratio=0.5-->',
    );
    expect(edited(named, "")).toBe("![sea](/api/files/ORG/ID)<!--uniffy:image-ratio=0.5-->");
    expect(textOf(PICTURE)).toBe("");
    expect(textOf(edited(PICTURE, 'A "b"\nc \\ d') ?? "")).toBe('A "b" c \\ d');
  });

  it("gives a video a title, changes it and takes it away", () => {
    const video = "[[[video|/api/files/ORG/ID]]]";
    const named = edited(video, "First day");
    expect(named).toBe("[[[video|/api/files/ORG/ID|First day]]]");
    expect(textOf(named ?? "")).toBe("First day");
    expect(textOf(edited(named ?? "", "Day [2]") ?? "")).toBe("Day \uFF3B2\uFF3D");
    expect(edited(named ?? "", " ")).toBe(video);
  });

  it("keeps a formula whole, in a quote and a list as well", () => {
    expect(textOf("$$\nE = mc^2\n$$")).toBe("E = mc^2");
    expect(edited("$$\na\n$$", "b\n\nc $$")).toBe("$$\nb\nc \n$$");
    expect(edited("$$\na\n$$", " ")).toBeNull();
    const quoted = "> text\n>\n> $$\n> a\n> $$";
    expect(textOf(quoted)).toBe("a");
    expect(edited(quoted, "b\nc")).toBe("$$\n> b\n> c\n> $$");
  });

  it("shows a block of a quote without the marks of the quote", () => {
    const { shown, block } = blockOf("> $$\n> a\n> $$");
    expect(blockSource(shown, block)).toBe("$$\n a\n $$");
  });

  it("changes the language of code and nothing else of its line", () => {
    const { shown } = blockOf("```ts\nlet a;\n```");
    const fence = shown.pieces.find(({ kind }) => kind === "fence");
    expect(fence && blockText(fence)?.text).toBe("ts");
    expect(fence && withBlockText(fence, "c`s s")).toBe("```css");
  });

  it("has no words for a table", () => {
    expect(blockText(blockOf("| a |\n| - |\n| 1 |").block)).toBeNull();
  });
});
