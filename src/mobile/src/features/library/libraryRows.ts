import type { SerializedBookmarkItem } from "@features/bookmarks/bookmarksSerializer";
import { LIBRARY_TYPES } from "@features/library/libraryTypes";
import type { SerializedTaggedItem } from "@features/tags/tagSerializer";
import type { UrnType } from "@shared/lib/contentTypes";

const DAY_MS = 86_400_000;

type Section = { kind: "section"; key: string; title: string; count?: number };
export type BookmarkRow = Section | { kind: "bookmark"; key: string; item: SerializedBookmarkItem };
export type TaggedRow = Section | { kind: "item"; key: string; item: SerializedTaggedItem };

function savedPeriod(iso: string, now: Date): string {
  const saved = new Date(iso).getTime();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  if (saved >= today) return "Today";
  if (saved >= today - DAY_MS) return "Yesterday";
  if (saved >= today - 7 * DAY_MS) return "Past week";
  if (saved >= today - 30 * DAY_MS) return "Past month";
  return "Earlier";
}

/** A heading for each period, then what was saved in it. Items arrive newest first. */
export function bookmarkRows(items: SerializedBookmarkItem[], now = new Date()): BookmarkRow[] {
  const rows: BookmarkRow[] = [];
  let period: string | null = null;
  for (const item of items) {
    const next = savedPeriod(item.createdAt, now);
    if (next !== period) rows.push({ kind: "section", key: `section:${next}`, title: next });
    period = next;
    rows.push({ kind: "bookmark", key: item.id, item });
  }
  return rows;
}

/** Items under their type, the largest group first. Counts wait until every page is there. */
export function taggedRows(items: SerializedTaggedItem[], complete: boolean): TaggedRow[] {
  const groups = new Map<UrnType | null, SerializedTaggedItem[]>();
  for (const item of items) {
    const group = groups.get(item.type);
    if (group) group.push(item);
    else groups.set(item.type, [item]);
  }
  return [...groups.entries()]
    .sort((a, b) => b[1].length - a[1].length)
    .flatMap(([type, group]): TaggedRow[] => [
      {
        kind: "section",
        key: `section:${type ?? "other"}`,
        title: type ? LIBRARY_TYPES[type].labelPlural : "Other",
        count: complete ? group.length : undefined,
      },
      ...group.map((item): TaggedRow => ({ kind: "item", key: item.urn, item })),
    ]);
}
