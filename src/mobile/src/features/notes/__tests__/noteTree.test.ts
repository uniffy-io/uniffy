import { describe, expect, it } from "vitest";
import { AccessMode } from "@uniffy/proto/common/v1/common_pb";
import {
  accessAfterMove,
  compareTreeNodes,
  flattenTreePages,
  folderSummary,
  formatNoteCount,
  mergeNoteStreams,
  sectionOfPlacement,
} from "@features/notes/noteTree";
import type { TreeNode } from "@features/notes/noteTree";

const ME = "user-me";

function node(id: string, overrides: Partial<TreeNode> = {}): TreeNode {
  return {
    id,
    title: id,
    type: "note",
    isCanvas: false,
    accessMode: AccessMode.OWNER_ONLY,
    ownerId: ME,
    hasChildren: false,
    ...overrides,
  };
}

const folder = (id: string, title = id) => node(id, { type: "folder", title });
const ids = (nodes: TreeNode[]) => nodes.map((n) => n.id);
const edited = (id: string, seconds: number) => node(id, { updatedAt: { seconds, nanos: 0 } });

describe("compareTreeNodes", () => {
  it("puts folders first, then titles without case, then ids", () => {
    const nodes = [node("b", { title: "beta" }), folder("z"), node("a2", { title: "Alpha" })];
    nodes.push(node("a1", { title: "alpha" }));
    expect(ids(nodes.sort(compareTreeNodes("tree")))).toEqual(["z", "a1", "a2", "b"]);
  });

  it("orders recent by newest edit, ties by id descending", () => {
    const nodes = [edited("a", 10), edited("c", 30), edited("b", 30)];
    expect(ids(nodes.sort(compareTreeNodes("recent")))).toEqual(["c", "b", "a"]);
  });
});

describe("mergeNoteStreams", () => {
  it("keeps a complete stream whole and sorted", () => {
    const merged = mergeNoteStreams(
      [{ items: [node("b"), folder("f"), node("a")], hasMore: false }],
      "tree",
    );
    expect(ids(merged.items)).toEqual(["f", "a", "b"]);
    expect(merged.limiting).toEqual([]);
  });

  it("hides rows past the last loaded row of a stream with more pages", () => {
    // Personal has loaded up to "c" and has more; shared is complete. "d" and "e" from shared
    // would be overtaken by personal rows still on the server, so they wait.
    const merged = mergeNoteStreams(
      [
        { items: [node("a"), node("c")], hasMore: true },
        { items: [node("b"), node("d"), node("e")], hasMore: false },
      ],
      "tree",
    );
    expect(ids(merged.items)).toEqual(["a", "b", "c"]);
    expect(merged.limiting).toEqual([0]);
  });

  it("asks the stream whose last row sorts first for more", () => {
    const merged = mergeNoteStreams(
      [
        { items: [edited("x", 50)], hasMore: true },
        { items: [edited("y", 90), edited("z", 20)], hasMore: true },
      ],
      "recent",
    );
    expect(ids(merged.items)).toEqual(["y", "x"]);
    expect(merged.limiting).toEqual([0]);
  });

  it("shows nothing while a shown stream has no first page", () => {
    const merged = mergeNoteStreams(
      [
        { items: [], hasMore: true },
        { items: [node("a")], hasMore: false },
      ],
      "tree",
    );
    expect(merged.items).toEqual([]);
    expect(merged.limiting).toEqual([0]);
  });

  it("lists a repeated row once", () => {
    const merged = mergeNoteStreams(
      [
        { items: [node("a")], hasMore: false },
        { items: [node("a"), node("b")], hasMore: false },
      ],
      "tree",
    );
    expect(ids(merged.items)).toEqual(["a", "b"]);
  });
});

describe("flattenTreePages", () => {
  it("keeps page order and drops a row a later page repeats", () => {
    const pages = [
      { nodes: [node("a"), node("b")], nextCursor: "c1" },
      { nodes: [node("b"), node("c")], nextCursor: null },
    ];
    expect(ids(flattenTreePages(pages))).toEqual(["a", "b", "c"]);
    expect(flattenTreePages(undefined)).toEqual([]);
  });
});

describe("accessAfterMove", () => {
  const { OWNER_ONLY, EXPLICIT_MEMBERS, OPEN_TO_ORG } = AccessMode;

  it("keeps the access of a note between personal places", () => {
    expect(accessAfterMove(EXPLICIT_MEMBERS, OWNER_ONLY)).toBeUndefined();
    expect(accessAfterMove(OWNER_ONLY, EXPLICIT_MEMBERS)).toBeUndefined();
    expect(accessAfterMove(OPEN_TO_ORG, OPEN_TO_ORG)).toBeUndefined();
  });

  it("changes it between a personal place and the organization", () => {
    expect(accessAfterMove(EXPLICIT_MEMBERS, OPEN_TO_ORG)).toBe(OPEN_TO_ORG);
    expect(accessAfterMove(OPEN_TO_ORG, OWNER_ONLY)).toBe(OWNER_ONLY);
  });
});

describe("sectionOfPlacement", () => {
  const at = (accessMode: AccessMode, ownerId: string) =>
    sectionOfPlacement({ id: "n", parentId: null, accessMode, ownerId }, ME);

  it("matches the server's section rules", () => {
    expect(at(AccessMode.OPEN_TO_ORG, "someone-else")).toBe("organization");
    expect(at(AccessMode.OPEN_TO_ORG, ME)).toBe("organization");
    expect(at(AccessMode.EXPLICIT_MEMBERS, ME)).toBe("personal");
    expect(at(AccessMode.OWNER_ONLY, ME)).toBe("personal");
    expect(at(AccessMode.EXPLICIT_MEMBERS, "someone-else")).toBe("shared");
  });
});

describe("counts", () => {
  it("marks a capped count", () => {
    expect(formatNoteCount(10_000, true)).toBe("10,000+");
    expect(formatNoteCount(12, false)).toBe("12");
  });

  it("summarizes a folder", () => {
    expect(folderSummary(0, 0, false)).toBeNull();
    expect(folderSummary(3, 1, false)).toBe("1 folder, 2 notes");
    expect(folderSummary(2, 2, false)).toBe("2 folders");
    expect(folderSummary(10_000, 40, true)).toBe("10,000+ items");
  });
});
