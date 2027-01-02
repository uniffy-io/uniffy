import { readdirSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { appPathForLink } from "@shared/lib/appLinks";
import { bindNavigation, openFromOutside } from "@shared/navigation/openRoute";
import { firstScreenAt, inOwnTab, inTab, ownTab } from "@shared/navigation/tabRoutes";

const navigator = vi.hoisted(() => ({ navigate: vi.fn(), dispatch: vi.fn() }));

vi.mock("expo-router", () => ({ router: { navigate: navigator.navigate } }));
vi.mock("expo-router/react-navigation", () => ({
  CommonActions: {},
  StackActions: { popTo: (_: string, { screen }: { screen: string }) => screen },
}));

const SERVER = "https://acme.uniffy.io";
const ID = "0e8f1b9e-6f0a-4a53-9c1f-0d5f3b1f2a77";
const OTHER = "5b0c6a0e-90f4-4b0e-8a55-7a52d4f0b6c1";

/** Every route, with an address that opens it, or what opens in its place. Null opens Home. */
const ROUTES: Record<string, string | null | readonly [address: string, page: string | null]> = {
  "": "/",
  notes: "/notes",
  "notes/[id]": `/notes/${ID}`,
  "notes/folder/[id]": `/notes/folder/${ID}`,
  "notes/graph": "/notes/graph",
  "notes/trash": "/notes/trash",
  calendar: "/calendar?calendar=c1",
  "calendar/[id]": `/calendar/${ID}__occurrence__2027-01-05`,
  chat: "/chat?tab=threads",
  "chat/[id]": `/chat/${ID}?call=join`,
  "chat/browse": "/chat/browse",
  "chat/thread/[id]": `/chat/thread/${ID}?channelId=${OTHER}&message=${ID}`,
  calls: `/calls?channelId=${ID}`,
  "calls/[id]": `/calls/${ID}`,
  files: "/files?folder=f1",
  "files/[id]": `/files/${ID}`,
  "files/folder/[id]": `/files/folder/${ID}`,
  "files/trash": "/files/trash",
  projects: "/projects",
  "projects/[id]": `/projects/${ID}?view=view_abc`,
  "projects/approvals": "/projects/approvals?period=2027-01-02",
  "projects/portfolio": "/projects/portfolio",
  "projects/resources": `/projects/resources?projectId=${ID}`,
  "projects/review/[userId]": `/projects/review/${ID}?day=2027-01-02`,
  "projects/settings": `/projects/settings?id=${ID}`,
  "projects/task/[id]": `/projects/task/${ID}`,
  "projects/time": "/projects/time",
  library: "/library",
  "library/tags": "/library/tags",
  "library/tags/[id]": "/library/tags/design?name=Design%20system",
  bookmarks: ["/bookmarks", "/library"],
  tags: ["/tags", "/library/tags"],
  "tags/[id]": ["/tags/design", "/library/tags/design"],
  notifications: "/notifications",
  search: "/search?query=plan%20b&domain=files",
  you: "/you",
  "you/appearance": "/you/appearance",
  "you/calls": "/you/calls",
  "you/notifications": "/you/notifications",
  "you/organization": "/you/organization",
  "you/security": "/you/security",
  "you/sessions": "/you/sessions",
  "accept-invite": "/accept-invite?token=a%2Bb",

  "notes/edit": [`/notes/edit?noteId=${ID}&initialContent=x`, `/notes/${ID}`],
  "calendar/create": ["/calendar/create?title=x", "/calendar"],
  "calendar/description": [`/calendar/description?eventId=${ID}`, `/calendar/${ID}`],
  "chat/create": ["/chat/create", "/chat"],
  "projects/create": [`/projects/create?projectId=${ID}`, `/projects/${ID}`],
  "projects/task/create": [`/projects/task/create?projectId=${ID}`, `/projects/${ID}`],
  "projects/task/description": [`/projects/task/description?taskId=${ID}`, `/projects/task/${ID}`],
  "create-organization": ["/create-organization", "/you/organization"],
  "you/delete-account": ["/you/delete-account", "/you"],

  auth: ["/auth", null],
  "enroll-mfa": ["/enroll-mfa?token=t", null],
  "select-org": ["/select-org", null],
};

/** What the web app has under another address, or not at all on a phone. */
const WEB_ADDRESSES: readonly (readonly [address: string, page: string | null])[] = [
  ["/auth/accept-invite?token=a%2Bb", "/accept-invite?token=a%2Bb"],
  [`/calendar?event=${ID}`, `/calendar/${ID}`],
  [`/chat/${ID}#${OTHER}`, `/chat/${ID}?message=${OTHER}`],
  [`/chat/${ID}#top`, `/chat/${ID}`],
  ["/chat?agentFolder=f1", "/chat"],
  ["/chat/threads", "/chat?tab=threads"],
  ["/chat/unreads", "/chat?tab=unread"],
  ["/chat/drafts", "/chat"],
  ["/library/graph?depth=2", "/notes/graph"],
  ["/library/tags?types=1", "/library/tags"],
  ["/notes/tags", "/library/tags"],
  ["/files/tags", "/library/tags"],
  ["/portfolio", "/projects/portfolio"],
  [`/projects/${ID}/tasks/${OTHER}`, `/projects/task/${OTHER}`],
  [`/projects/task/${ID}/page`, `/projects/task/${ID}`],
  [`/projects/${ID}/settings?section=fields`, `/projects/settings?id=${ID}`],
  [`/projects/time/review/${ID}?day=2027-01-02`, `/projects/review/${ID}?day=2027-01-02`],
  ["/settings", "/you"],
  ["/settings?section=security", "/you/security"],
  ["/settings?section=shortcuts", "/you"],
  ["/preferences", "/you"],
  ["/admin/members", null],
  ["/platform", null],
  ["/people", null],
  ["/agents/chats", null],
  ["/files/filters", null],
  ["/calendar/respond?token=t", null],
  [`/projects/${ID}/time`, null],
  [`/rooms/${ID}`, null],
];

const APP = new URL("../../../app/", import.meta.url);

/** The addresses of all files in `src/app`. */
function routesOfApp(): string[] {
  const files = readdirSync(APP, { recursive: true, encoding: "utf8" });
  const routes = files
    .filter((file) => /\.tsx?$/.test(file) && !/(?:^|\/)[_+][^/]+$/.test(file))
    .map((file) =>
      file
        .replace(/\.tsx?$/, "")
        .split("/")
        .filter((part) => part !== "index" && !part.startsWith("("))
        .join("/"),
    );
  return [...new Set(routes)];
}

const isPlaceholder = (part: string) => part.startsWith("[");

/** The route the router opens: words that are written out win over a placeholder. */
function routeAt(path: string): string | undefined {
  const words = path.split("?")[0].split("/").filter(Boolean);
  return routesOfApp()
    .filter((route) => {
      const parts = route.split("/").filter(Boolean);
      return (
        parts.length === words.length &&
        parts.every((part, i) => isPlaceholder(part) || part === words[i])
      );
    })
    .sort(
      (a, b) =>
        a.split("/").filter(isPlaceholder).length - b.split("/").filter(isPlaceholder).length,
    )[0];
}

const links = Object.entries(ROUTES).map(([route, entry]) => {
  const [address, page] = Array.isArray(entry) ? entry : [entry, entry];
  return { route, address, page } as { route: string; address: string; page: string | null };
});

function openWarm(path: string): string {
  navigator.navigate.mockClear();
  navigator.dispatch.mockClear();
  bindNavigation({
    isReady: () => true,
    dispatch: navigator.dispatch,
    getRootState: () => ({ routes: [{ name: "(tabs)" }] }),
  } as never);
  openFromOutside(path);
  return navigator.dispatch.mock.calls[0]?.[0] ?? navigator.navigate.mock.calls[0]?.[0];
}

describe("links to the routes of the app", () => {
  it("has an answer for each route", () => {
    expect(Object.keys(ROUTES).sort()).toEqual(routesOfApp().sort());
  });

  it.each(links)("$address", ({ route, address, page }) => {
    for (const link of [`uniffy:/${address}`, `uniffy://${address}`, `${SERVER}${address}`]) {
      expect(appPathForLink(link, SERVER)).toBe(page);
    }
    if (page === address) expect(routeAt(page)).toBe(route);
    else if (page) expect(routesOfApp()).toContain(routeAt(page));
  });

  it.each(links.flatMap(({ page }) => (page && page !== "/" ? [page] : [])))(
    "opens %s in its own tab on a start and while the app runs",
    (page) => {
      if (page.startsWith("/accept-invite")) {
        expect(inOwnTab(page)).toBe(page);
        return;
      }
      expect(inOwnTab(page)).toBe(inTab(page, ownTab(page)));
      expect(openWarm(page)).toBe(firstScreenAt(page)?.tab ?? inTab(page, ownTab(page)));
    },
  );
});

describe("links of the web app", () => {
  it.each(WEB_ADDRESSES)("%s", (address, page) => {
    expect(appPathForLink(`${SERVER}${address}`, SERVER)).toBe(page);
    expect(appPathForLink(`uniffy:/${address}`, SERVER)).toBe(page);
    if (page) expect(routesOfApp()).toContain(routeAt(page));
  });
});

describe("other links", () => {
  it("takes a bare path, and slashes at its end", () => {
    expect(appPathForLink(`/projects/${ID}`, SERVER)).toBe(`/projects/${ID}`);
    expect(appPathForLink(`${SERVER}/notes/trash/`, SERVER)).toBe("/notes/trash");
    expect(appPathForLink("uniffy://calendar/?calendar=c1", SERVER)).toBe("/calendar?calendar=c1");
    expect(appPathForLink("uniffy://", SERVER)).toBe("/");
  });

  it("keeps the letters of a name", () => {
    expect(appPathForLink("uniffy://library/tags/a%2Fb%20%C3%BC", SERVER)).toBe(
      "/library/tags/a%2Fb%20%C3%BC",
    );
  });

  it("knows no page for other hosts, unknown paths and pages without their item", () => {
    for (const link of [
      `https://example.com/projects/${ID}`,
      "https://example.com/auth/accept-invite?token=abc",
      `${SERVER}/notes/n1`,
      `${SERVER}/projects/p1`,
      `${SERVER}/projects/settings`,
      `${SERVER}/chat/thread/${ID}`,
      `${SERVER}/notes/${ID}/more`,
      "uniffy://expo-development-client/?url=x",
    ]) {
      expect(appPathForLink(link, SERVER)).toBeNull();
    }
    expect(appPathForLink("not a url at all", "not an origin")).toBeNull();
  });
});
