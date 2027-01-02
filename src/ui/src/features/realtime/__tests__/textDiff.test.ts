import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { replaceMarkdownYText } from "@/features/realtime/markdown";
import { diffEdits, diffStrings } from "@/features/realtime/textDiff";

function applyDelta(prev: string, next: string): string {
  const delta = diffStrings(prev, next);
  if (!delta) return prev;
  return prev.slice(0, delta.index) + delta.insert + prev.slice(delta.index + delta.deleteCount);
}

describe("diffStrings", () => {
  it("returns null for equal strings", () => {
    expect(diffStrings("same", "same")).toBeNull();
    expect(diffStrings("", "")).toBeNull();
  });

  it("produces a delta bounded by the changed region, not the doc", () => {
    const prev = `# Title\n\n${"lorem ipsum ".repeat(200)}end`;
    const next = prev.replace("end", "end!");
    const delta = diffStrings(prev, next);
    expect(delta).not.toBeNull();
    expect(delta!.deleteCount).toBe(0);
    expect(delta!.insert).toBe("!");
  });

  it("reconstructs the target for inserts, deletes, and replacements", () => {
    const cases: Array<[string, string]> = [
      ["", "fresh"],
      ["gone", ""],
      ["hello world", "hello brave world"],
      ["hello brave world", "hello world"],
      ["abcdef", "abXYef"],
      ["aaaa", "aa"],
      ["aa", "aaaa"],
      ["repeat repeat", "repeat mid repeat"],
    ];
    for (const [prev, next] of cases) {
      expect(applyDelta(prev, next)).toBe(next);
    }
  });

  it("handles multi-byte and surrogate-pair content", () => {
    expect(applyDelta("café", "cafés")).toBe("cafés");
    expect(applyDelta("a\u{1F600}b", "a\u{1F601}b")).toBe("a\u{1F601}b");
  });
});

describe("diffEdits", () => {
  const apply = (prev: string, next: string) => {
    let text = prev;
    for (const { index, deleteCount, insert } of diffEdits(prev, next).reverse())
      text = text.slice(0, index) + insert + text.slice(index + deleteCount);
    return text;
  };

  it("keeps the text between two far changes out of the edits", () => {
    const body = "lorem ipsum ".repeat(200);
    expect(diffEdits(`* one\n\n${body}\n\nend`, `- one\n\n${body}\n\nend!`)).toEqual([
      { index: 0, deleteCount: 1, insert: "-" },
      { index: 12 + body.length, deleteCount: 0, insert: "!" },
    ]);
  });

  it("keeps every cell of a large table that gets other column widths and a line before it", () => {
    const rows = Array.from({ length: 120 }, (_, row) => [`row ${row}`, `${row * 7}`, "open"]);
    const narrow = rows.map((cells) => `| ${cells.join(" | ")} |`).join("\n");
    const wide = rows
      .map((cells) => `| ${cells.map((cell) => cell.padEnd(24)).join(" | ")} |`)
      .join("\n");
    const prev = `${narrow}\n\nend`;
    const next = `new\n\n${wide}\n\nend!`;
    expect(apply(prev, next)).toBe(next);
    for (const edit of diffEdits(prev, next)) {
      expect(edit.deleteCount).toBe(0);
      expect(edit.insert).toMatch(/^( +|new\n\n|!)$/);
    }
  });

  it("reconstructs texts that share nothing, texts with other line counts and empty texts", () => {
    const lines = (word: string, count: number) => `${word} text\n`.repeat(count);
    const cases: Array<[string, string]> = [
      ["a".repeat(3000), "b".repeat(3000)],
      [lines("first", 900), lines("second", 900)],
      [lines("first", 900), `${lines("second", 400)}${lines("third", 300)}end`],
      ["* a\n* b\n\nend", "- a\n- new\n- b\n\nend!"],
      ["* a", ""],
      ["", "- a"],
    ];
    for (const [prev, next] of cases) expect(apply(prev, next)).toBe(next);
  });

  it.each([
    ["a\u{1F600}b", "a\u{1F601}b"],
    ["a\u{1F600}b", "a\u{1FA00}b"],
    ["* \u{1F600}\u{1F600} x", "- \u{1F601}\u{1F600} xy"],
  ])("writes %j over %j without breaking a surrogate pair", (prev, next) => {
    const doc = new Y.Doc();
    replaceMarkdownYText(doc, prev, "seed");
    replaceMarkdownYText(doc, next, "edit");
    expect(doc.getText("markdown").toString()).toBe(next);
    doc.destroy();
  });
});
