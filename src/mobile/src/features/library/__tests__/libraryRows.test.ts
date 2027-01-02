import { describe, expect, it, vi } from "vitest";
import type { SerializedBookmarkItem } from "@features/bookmarks/bookmarksSerializer";
import { bookmarkRows, taggedRows } from "@features/library/libraryRows";
import type { SerializedTaggedItem } from "@features/tags/tagSerializer";

vi.mock("@features/library/libraryTypes", () => ({
  LIBRARY_TYPES: { NOTE: { labelPlural: "Notes" }, FILE: { labelPlural: "Files" } },
}));

const NOW = new Date(2026, 5, 20, 15, 0);

function bookmark(id: string, savedAt: Date): SerializedBookmarkItem {
  return {
    id,
    urn: `urn:uniffy:content:NOTE:${id}`,
    title: id,
    description: "",
    typeLabel: "Note",
    type: "NOTE",
    domain: "notes",
    route: `/notes/${id}`,
    availability: "available",
    createdAt: savedAt.toISOString(),
  };
}

function tagged(type: "NOTE" | "FILE", id: string): SerializedTaggedItem {
  return {
    urn: `urn:uniffy:content:${type}:${id}`,
    title: id,
    snippet: "",
    type,
    domain: null,
    route: null,
    updatedAt: "",
  };
}

const outline = (rows: { key: string }[]) => rows.map((row) => row.key);

describe("bookmarkRows", () => {
  it("puts one heading over each period", () => {
    const rows = bookmarkRows(
      [
        bookmark("a", new Date(2026, 5, 20, 0, 0)),
        bookmark("b", new Date(2026, 5, 19, 23, 59)),
        bookmark("c", new Date(2026, 5, 14)),
        bookmark("d", new Date(2026, 5, 13, 12)),
        bookmark("e", new Date(2026, 5, 1)),
        bookmark("f", new Date(2025, 0, 1)),
      ],
      NOW,
    );
    expect(outline(rows)).toEqual([
      "section:Today",
      "a",
      "section:Yesterday",
      "b",
      "section:Past week",
      "c",
      "d",
      "section:Past month",
      "e",
      "section:Earlier",
      "f",
    ]);
  });
});

describe("taggedRows", () => {
  const items = [tagged("NOTE", "n1"), tagged("FILE", "f1"), tagged("FILE", "f2")];

  it("starts with the largest group", () => {
    expect(outline(taggedRows(items, true))).toEqual([
      "section:FILE",
      "urn:uniffy:content:FILE:f1",
      "urn:uniffy:content:FILE:f2",
      "section:NOTE",
      "urn:uniffy:content:NOTE:n1",
    ]);
  });

  it("counts a group only when every page is there", () => {
    const counts = (complete: boolean) =>
      taggedRows(items, complete).flatMap((row) => (row.kind === "section" ? [row.count] : []));
    expect(counts(true)).toEqual([2, 1]);
    expect(counts(false)).toEqual([undefined, undefined]);
  });
});
