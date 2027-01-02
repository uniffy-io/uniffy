import { BARE_SCREENS, TASK_SCREENS } from "@shared/navigation/rootScreens";

/** Names of the tabs in the navigator. Each is the route group of its stack. */
export type TabName = "(home)" | "(notes)" | "(calendar)" | "(chat)" | "(files)" | "(projects)";

/** The screen each tab starts with. */
export const FIRST_SCREENS: Readonly<Record<TabName, string>> = {
  "(home)": "index",
  "(notes)": "notes/index",
  "(calendar)": "calendar/index",
  "(chat)": "chat/index",
  "(files)": "files/index",
  "(projects)": "projects/index",
};

/**
 * Titles the header has before a page is drawn, so a page opened from a link starts with its bar
 * in place. A page that is missing here gets its name from the content it loads.
 */
export const PAGE_TITLES: Readonly<Record<string, string>> = {
  "notes/trash": "Trash",
  "notes/graph": "Knowledge graph",
  "files/trash": "Trash",
  "chat/browse": "Browse channels",
  "chat/thread/[id]": "Thread",
  "calls/index": "Call history",
  "projects/settings": "Settings",
  "projects/resources": "Resources",
  "projects/portfolio": "Portfolio",
  "projects/time": "My time",
  "projects/approvals": "Approvals",
  "library/index": "Library",
  "library/tags/index": "Library",
  "notifications/index": "Notifications",
  "search/index": "Search",
  "you/index": "You",
  "you/appearance": "Appearance",
  "you/calls": "Calls",
  "you/notifications": "Notifications",
  "you/organization": "Organization",
  "you/security": "Security",
  "you/sessions": "Sessions",
  "+not-found": "Not found",
};

const OWN_TAB: Readonly<Record<string, TabName>> = {
  notes: "(notes)",
  calendar: "(calendar)",
  chat: "(chat)",
  // Calls take place in conversations.
  calls: "(chat)",
  files: "(files)",
  projects: "(projects)",
};
const ROOT_PATHS = new Set<string>([...BARE_SCREENS, ...Object.keys(TASK_SCREENS)]);

/** The path without its query and without slashes at its ends. */
function bare(path: string): string {
  return path.split(/[?#]/)[0].replace(/^\/+|\/+$/g, "");
}

/** The tab a page belongs to by its content. */
export function ownTab(path: string): TabName {
  return OWN_TAB[bare(path).split("/")[0]] ?? "(home)";
}

/** True for a screen of the root stack, which covers the tabs. */
export function coversTabs(path: string): boolean {
  return ROOT_PATHS.has(bare(path));
}

/** The tab that starts with this path, and the params of its first screen. */
export function firstScreenAt(
  path: string,
): { tab: TabName; screen: string; params?: Record<string, string> } | null {
  const tab = ownTab(path);
  const screen = FIRST_SCREENS[tab];
  if (bare(path) !== screen.replace(/\/?index$/, "")) return null;
  const query = /\?([^#]*)/.exec(path)?.[1];
  const params = query ? Object.fromEntries(new URLSearchParams(query)) : undefined;
  return { tab, screen, params };
}

/** The address of a page inside of one tab. Without the groups the router takes the open one. */
export function inTab(path: string, tab: TabName): string {
  return `/(tabs)/${tab}${path}`;
}

/** The address for a start of the app, with the first screen of its own domain below the page. */
export function inOwnTab(path: string): string {
  return coversTabs(path) || path === "/" ? path : inTab(path, ownTab(path));
}
