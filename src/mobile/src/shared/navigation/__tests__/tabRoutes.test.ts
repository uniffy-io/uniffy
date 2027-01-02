import { describe, expect, it } from "vitest";
import { coversTabs, firstScreenAt, inOwnTab, inTab, ownTab } from "@shared/navigation/tabRoutes";

describe("ownTab", () => {
  it.each([
    ["/notes/n1", "(notes)"],
    ["/calendar/e1", "(calendar)"],
    ["/chat/thread/m1?channelId=c1", "(chat)"],
    ["/calls?channelId=c1", "(chat)"],
    ["/files/folder/f1", "(files)"],
    ["/projects/task/t1", "(projects)"],
    ["/library/tags", "(home)"],
    ["/you/security", "(home)"],
    ["/", "(home)"],
  ])("%s is in %s", (path, tab) => expect(ownTab(path)).toBe(tab));
});

describe("firstScreenAt", () => {
  it.each([
    ["/", "(home)", "index"],
    ["/chat/", "(chat)", "chat/index"],
    ["/projects", "(projects)", "projects/index"],
  ])("%s starts %s", (path, tab, screen) =>
    expect(firstScreenAt(path)).toEqual({ tab, screen, params: undefined }),
  );

  it("reads the params of a link", () => {
    expect(firstScreenAt("/calendar?calendar=a%2Bb#x")).toEqual({
      tab: "(calendar)",
      screen: "calendar/index",
      params: { calendar: "a+b" },
    });
  });

  it.each(["/notes/n1", "/calls", "/library", "/you", "/search"])("%s is a page", (path) =>
    expect(firstScreenAt(path)).toBeNull(),
  );
});

describe("the place of a page", () => {
  it("names the tab in the address", () => {
    expect(inTab("/notes/n1", "(chat)")).toBe("/(tabs)/(chat)/notes/n1");
    expect(inOwnTab("/projects/p1?view=v")).toBe("/(tabs)/(projects)/projects/p1?view=v");
    expect(inOwnTab("/calendar?calendar=c1")).toBe("/(tabs)/(calendar)/calendar?calendar=c1");
  });

  it("leaves screens of the root stack alone", () => {
    expect(inOwnTab("/accept-invite?token=t")).toBe("/accept-invite?token=t");
    expect(inOwnTab("/")).toBe("/");
  });

  it.each([
    ["/notes/edit?noteId=n1", true],
    ["/projects/task/create", true],
    ["/you/delete-account", true],
    ["/notes/n1", false],
    ["/you", false],
  ])("%s covers the tabs: %s", (path, covers) => expect(coversTabs(path)).toBe(covers));
});
