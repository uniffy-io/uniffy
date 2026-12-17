import { describe, expect, it } from "vitest";
import { AccessMode } from "@uniffy/proto/common/v1/common_pb";
import { NodeType } from "@uniffy/proto/notes/v1/notes_pb";
import {
  branchesToLoad,
  emptyTreeModel,
  isWithin,
  markTreeStale,
  mergeBranchIds,
  mergeBranchPage,
  placeRow,
  removeRow,
  revealRow,
  type TreeModel,
  type TreeRow,
} from "@/features/notes/store/notesTreeModel";

const VIEWER = "alice";

function folder(id: string, extra: Partial<TreeRow> = {}): TreeRow {
  return {
    id,
    title: id,
    nodeType: NodeType.FOLDER,
    accessMode: AccessMode.OWNER_ONLY,
    ownerId: VIEWER,
    hasChildren: true,
    ...extra,
  };
}

function leaf(id: string, extra: Partial<TreeRow> = {}): TreeRow {
  return {
    id,
    title: id,
    nodeType: NodeType.NOTE,
    accessMode: AccessMode.OWNER_ONLY,
    ownerId: VIEWER,
    hasChildren: false,
    ...extra,
  };
}

function page(
  model: TreeModel,
  key: string,
  rows: TreeRow[],
  options: { firstPage?: boolean; nextCursor?: string | null } = {},
): void {
  mergeBranchPage(model, key, rows, {
    firstPage: options.firstPage ?? true,
    nextCursor: options.nextCursor ?? null,
  });
}

const children = (model: TreeModel, key: string) => model.branches[key]?.childIds ?? [];

describe("mergeBranchIds", () => {
  const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
  const localIds = new Set(["m-local", "z-local", "b-local"]);
  const isLocal = (id: string) => localIds.has(id);

  it("restarts the span on a first page, keeping only rows this tab placed past it", () => {
    const merged = mergeBranchIds(
      ["a", "b-local", "c", "z-local", "y"],
      ["a", "d"],
      { firstPage: true, hasMore: true },
      isLocal,
      compare,
    );
    // c and y came from earlier pages and reload with the next one; b-local fell inside the span
    // and the server did not list it, so it is gone.
    expect(merged).toEqual(["a", "d", "z-local"]);
  });

  it("keeps earlier pages on a later page and drops placed rows its span disowns", () => {
    const merged = mergeBranchIds(
      ["a", "b", "m-local", "z-local"],
      ["k", "p"],
      { firstPage: false, hasMore: true },
      isLocal,
      compare,
    );
    expect(merged).toEqual(["a", "b", "k", "p", "z-local"]);
  });

  it("takes a complete first page as the whole branch", () => {
    expect(
      mergeBranchIds(["a", "z-local"], [], { firstPage: true, hasMore: false }, isLocal, compare),
    ).toEqual([]);
  });
});

describe("branch pages", () => {
  it("walks pages into one ordered branch without repeats", () => {
    const model = emptyTreeModel();
    page(model, "personal", [folder("A"), leaf("b")], { nextCursor: "c1" });
    expect(model.branches.personal.nextCursor).toBe("c1");
    page(model, "personal", [leaf("b"), leaf("c")], { firstPage: false });

    expect(children(model, "personal")).toEqual(["A", "b", "c"]);
    expect(model.branches.personal.nextCursor).toBeNull();
    expect(model.nodes.c.parentKey).toBe("personal");
  });

  it("orders folders first, then title", () => {
    const model = emptyTreeModel();
    page(model, "personal", [leaf("apple"), folder("Zebra"), leaf("Banana")]);
    expect(children(model, "personal")).toEqual(["Zebra", "apple", "Banana"]);
  });

  it("marks a folder with no children once its complete listing is empty", () => {
    const model = emptyTreeModel();
    page(model, "personal", [folder("F")]);
    page(model, "F", []);
    expect(model.nodes.F.hasChildren).toBe(false);
  });

  it("moves a row a listing finds elsewhere out of its old branch", () => {
    const model = emptyTreeModel();
    page(model, "personal", [folder("F"), leaf("n")]);
    page(model, "F", [leaf("n", { parentId: "F" })]);
    expect(children(model, "personal")).toEqual(["F"]);
    expect(children(model, "F")).toEqual(["n"]);
  });
});

describe("placeRow", () => {
  function loaded(): TreeModel {
    const model = emptyTreeModel();
    page(model, "personal", [folder("P")]);
    page(model, "P", [leaf("p1", { parentId: "P" })]);
    page(model, "organization", [folder("O", { accessMode: AccessMode.OPEN_TO_ORG })]);
    return model;
  }

  it("puts a note under a loaded folder of its section", () => {
    const model = loaded();
    placeRow(model, leaf("new", { parentId: "P" }), VIEWER);
    expect(children(model, "P")).toEqual(["new", "p1"]);
    expect(model.nodes.new.local).toBe(true);
  });

  it("lists a note whose parent sits in another section as a root of its own", () => {
    const model = loaded();
    placeRow(model, leaf("mine", { parentId: "O" }), VIEWER);
    expect(children(model, "personal")).toEqual(["P", "mine"]);
    expect(children(model, "O")).toEqual([]);
  });

  it("lists a note whose parent the viewer cannot see as a root", () => {
    const model = loaded();
    placeRow(model, leaf("orphan", { parentId: "hidden" }), VIEWER, "hidden");
    expect(children(model, "personal")).toContain("orphan");
  });

  it("files a note under an unloaded parent in that parent's branch", () => {
    const model = loaded();
    placeRow(model, leaf("deep", { parentId: "unloaded" }), VIEWER);
    expect(children(model, "personal")).not.toContain("deep");
    expect(children(model, "unloaded")).toEqual(["deep"]);
  });

  it("moves a folder to its new section and leaves its children as roots of the old one", () => {
    const model = loaded();
    placeRow(model, folder("P", { accessMode: AccessMode.OPEN_TO_ORG }), VIEWER);

    expect(children(model, "organization")).toEqual(["O", "P"]);
    expect(children(model, "personal")).toEqual(["p1"]);
    expect(model.nodes.p1.parentKey).toBe("personal");
    expect(model.branches.P).toBeUndefined();
    expect(model.nodes.P.section).toBe("organization");
  });

  it("adopts roots that name a newly placed folder as their parent", () => {
    const model = emptyTreeModel();
    page(model, "shared", [leaf("child", { ownerId: "bob", parentId: "F" })]);
    placeRow(model, folder("F", { ownerId: "bob" }), VIEWER);

    expect(children(model, "shared")).toEqual(["F"]);
    expect(children(model, "F")).toEqual(["child"]);
  });

  it("re-sorts a renamed row in its branch", () => {
    const model = loaded();
    placeRow(model, leaf("p0", { parentId: "P", title: "zzz" }), VIEWER);
    placeRow(model, leaf("p0", { parentId: "P", title: "aaa" }), VIEWER);
    expect(children(model, "P")).toEqual(["p0", "p1"]);
  });
});

describe("removeRow", () => {
  function nested(): TreeModel {
    const model = emptyTreeModel();
    page(model, "personal", [folder("F")]);
    page(model, "F", [folder("G", { parentId: "F" }), leaf("n", { parentId: "F" })]);
    page(model, "G", [leaf("g1", { parentId: "G" })]);
    return model;
  }

  it("drops a trashed folder with everything below it", () => {
    const model = nested();
    removeRow(model, "F", true);
    expect(children(model, "personal")).toEqual([]);
    expect(Object.keys(model.nodes)).toEqual([]);
  });

  it("keeps the children of a folder the viewer lost as roots of its section", () => {
    const model = nested();
    removeRow(model, "F", false);
    expect(children(model, "personal")).toEqual(["G", "n"]);
    expect(children(model, "G")).toEqual(["g1"]);
  });

  it("reloads the section when a lost folder held children it never listed", () => {
    const model = emptyTreeModel();
    page(model, "personal", [folder("F")]);
    removeRow(model, "F", false);
    expect(model.branches.personal.stale).toBe(true);
  });
});

describe("revealRow", () => {
  it("places the path of the section and returns it to expand", () => {
    const model = emptyTreeModel();
    const ancestors = [
      folder("Org", { accessMode: AccessMode.OPEN_TO_ORG }),
      folder("A", { parentId: "Org" }),
      folder("B", { parentId: "A" }),
    ];
    const expand = revealRow(model, leaf("n", { parentId: "B" }), ancestors, VIEWER);

    // Org sits in another section, so the personal path starts at A.
    expect(expand).toEqual(["personal", "A", "B"]);
    expect(children(model, "personal")).toEqual(["A"]);
    expect(children(model, "A")).toEqual(["B"]);
    expect(children(model, "B")).toEqual(["n"]);
    expect(model.nodes.A.parentId).toBe("Org");
    expect(model.nodes.Org).toBeUndefined();
  });

  it("shows a note without visible ancestors at the root and expands a routed folder", () => {
    const model = emptyTreeModel();
    expect(revealRow(model, folder("F", { parentId: "hidden" }), [], VIEWER)).toEqual([
      "personal",
      "F",
    ]);
    expect(children(model, "personal")).toEqual(["F"]);
  });

  it("keeps the revealed path when the first page of the section does not reach it", () => {
    const model = emptyTreeModel();
    revealRow(model, leaf("n", { parentId: "zz" }), [folder("zz")], VIEWER);
    page(model, "personal", [folder("aa"), folder("bb")], { nextCursor: "next" });
    expect(children(model, "personal")).toEqual(["aa", "bb", "zz"]);
  });
});

describe("branchesToLoad", () => {
  it("loads expanded branches on screen and skips failed and collapsed ones", () => {
    const model = emptyTreeModel();
    page(model, "personal", [
      folder("A"),
      folder("B"),
      folder("C"),
      folder("E", { hasChildren: false }),
    ]);
    model.branches.B = { childIds: [], nextCursor: null, status: "error", stale: false };
    page(model, "organization", [folder("X", { accessMode: AccessMode.OPEN_TO_ORG })]);

    const expanded = new Set(["personal", "A", "B", "E", "X", "shared"]);
    // X is expanded but its section is collapsed; E has no children to load.
    expect(branchesToLoad(model, expanded)).toEqual(["A", "shared"]);

    markTreeStale(model);
    expect(branchesToLoad(model, expanded)).toEqual(["personal", "A", "B", "shared"]);
  });
});

describe("isWithin", () => {
  it("finds a folder below the dragged one", () => {
    const model = emptyTreeModel();
    page(model, "personal", [folder("F")]);
    page(model, "F", [folder("G", { parentId: "F" })]);
    expect(isWithin(model, "G", "F")).toBe(true);
    expect(isWithin(model, "F", "G")).toBe(false);
  });
});
