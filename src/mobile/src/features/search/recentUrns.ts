import type { UrnType } from "@shared/lib/contentTypes";

// A few more than a list shows, since some of them can be deleted by the next visit.
const KEPT = 16;

const ID = "([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})";
const PAGES: [RegExp, UrnType][] = [
  [new RegExp(`^/notes/(?:folder/)?${ID}$`), "NOTE"],
  [new RegExp(`^/files/folder/${ID}$`), "FOLDER"],
  [new RegExp(`^/files/${ID}$`), "FILE"],
  [new RegExp(`^/projects/task/${ID}$`), "TASK"],
  [new RegExp(`^/projects/${ID}$`), "PROJECT"],
  [new RegExp(`^/calendar/${ID}$`), "CALENDAR_EVENT"],
];

/** The item a page shows. Conversations are left out, the chat list already starts with the newest. */
export function urnOfPath(pathname: string): string | null {
  for (const [page, type] of PAGES) {
    const id = page.exec(pathname)?.[1];
    if (id) return `urn:uniffy:content:${type}:${id}`;
  }
  return null;
}

export function remembered(urns: readonly string[], opened: string): string[] {
  return [opened, ...urns.filter((urn) => urn !== opened)].slice(0, KEPT);
}
