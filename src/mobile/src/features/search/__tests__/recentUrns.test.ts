import { describe, expect, it } from "vitest";
import { remembered, urnOfPath } from "@features/search/recentUrns";

const ID = "01a2ccc7-6f53-7707-8a5c-f971cfef8d2d";

describe("urnOfPath", () => {
  it.each([
    [`/notes/${ID}`, "NOTE"],
    [`/notes/folder/${ID}`, "NOTE"],
    [`/files/${ID}`, "FILE"],
    [`/files/folder/${ID}`, "FOLDER"],
    [`/projects/${ID}`, "PROJECT"],
    [`/projects/task/${ID}`, "TASK"],
    [`/calendar/${ID}`, "CALENDAR_EVENT"],
  ])("knows %s", (path, type) => {
    expect(urnOfPath(path)).toBe(`urn:uniffy:content:${type}:${ID}`);
  });

  it.each(["/", "/notes", "/notes/edit", `/chat/${ID}`, "/projects/settings", "/calendar/create"])(
    "leaves out %s",
    (path) => expect(urnOfPath(path)).toBeNull(),
  );
});

describe("remembered", () => {
  it("moves an item that is opened again to the front", () => {
    expect(remembered(["a", "b", "c"], "b")).toEqual(["b", "a", "c"]);
  });

  it("forgets the oldest", () => {
    const many = Array.from({ length: 20 }, (_, index) => `old-${index}`);
    const next = remembered(many, "new");
    expect(next).toHaveLength(16);
    expect(next[0]).toBe("new");
  });
});
