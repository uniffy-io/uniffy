import { describe, expect, it } from "vitest";
import { opensAfterSignIn, routeBehindSignIn } from "@shared/navigation/wantedRoute";
import type { RouteState } from "@shared/navigation/routeState";

const inRoot = (...routes: RouteState["routes"]): RouteState => ({
  index: 0,
  routes: [{ name: "__root", state: { index: routes.length - 1, routes } }],
});

describe("routeBehindSignIn", () => {
  it("builds the path of a page with its params", () => {
    const state = inRoot({ name: "projects/[id]", params: { id: "p1", view: "view board" } });
    expect(routeBehindSignIn(state)).toBe("/projects/p1?view=view%20board");
  });

  it("takes the page on top", () => {
    const calls = { name: "calls/index", params: { channelId: "c1" } };
    const chat = { name: "(chat)", state: { index: 1, routes: [{ name: "chat/index" }, calls] } };
    const state = inRoot({ name: "auth" }, { name: "(tabs)", state: { routes: [chat] } });
    expect(routeBehindSignIn(state)).toBe("/calls?channelId=c1");
  });

  it("leaves the groups of a tab out", () => {
    const calendar = { name: "calendar/index", params: { calendar: "k1" } };
    const state = inRoot({
      name: "(tabs)",
      state: {
        index: 1,
        routes: [{ name: "(home)" }, { name: "(calendar)", state: { routes: [calendar] } }],
      },
    });
    expect(routeBehindSignIn(state)).toBe("/calendar?calendar=k1");
  });

  it("finds the screen of a navigator that has not drawn yet", () => {
    const inner = { screen: "calendar/index", params: { calendar: "k1" }, pop: true };
    const params = { screen: "(calendar)", params: inner };
    expect(routeBehindSignIn(inRoot({ name: "(tabs)", params }))).toBe("/calendar?calendar=k1");
  });

  it("leaves out what a navigator was told", () => {
    const page = { name: "projects/[id]", params: { id: "p1", view: "v1", initial: false } };
    const tab = {
      name: "(projects)",
      params: { id: "p1", screen: page.name, params: page.params },
      state: { index: 1, routes: [{ name: "projects/index" }, page] },
    };
    const params = { screen: "(projects)", params: tab.params };
    const state = inRoot({ name: "(tabs)", params, state: { routes: [tab] } });
    expect(routeBehindSignIn(state)).toBe("/projects/p1?view=v1");
  });

  it.each([
    [
      "Home",
      {
        name: "(tabs)",
        state: { routes: [{ name: "(home)", state: { routes: [{ name: "index" }] } }] },
      },
    ],
    ["the sign-in screen", { name: "auth" }],
    ["a forced setup and its token", { name: "enroll-mfa", params: { token: "secret" } }],
    ["a path without a screen", { name: "+not-found", params: { "not-found": ["x"] } }],
    [
      "a path without a screen in a tab",
      {
        name: "(tabs)",
        state: { routes: [{ name: "(home)", state: { routes: [{ name: "+not-found" }] } }] },
      },
    ],
    ["a page without its id", { name: "notes/[id]" }],
  ])("remembers nothing of %s", (_, route) => {
    expect(routeBehindSignIn(inRoot(route))).toBeNull();
  });

  it("remembers nothing before there is a route", () => {
    expect(routeBehindSignIn(undefined)).toBeNull();
  });
});

describe("opensAfterSignIn", () => {
  const wanted = { path: "/projects/p1", server: "https://one.example" };

  it.each(["auth", "select-org", "enroll-mfa"])("opens after %s", (signedInOn) => {
    expect(opensAfterSignIn(wanted, { server: wanted.server, signedInOn })).toBe(true);
  });

  it.each(["accept-invite", "create-organization"])("does not open after %s", (signedInOn) => {
    expect(opensAfterSignIn(wanted, { server: wanted.server, signedInOn })).toBe(false);
  });

  it("does not open on another server", () => {
    const entry = { server: "https://two.example", signedInOn: "auth" };
    expect(opensAfterSignIn(wanted, entry)).toBe(false);
  });
});
