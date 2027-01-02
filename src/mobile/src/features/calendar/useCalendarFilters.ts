import { useCallback, useState } from "react";
import type { SerializedEvent } from "@features/calendar/calendarSerializer";

const NONE: ReadonlySet<string> = new Set();

function toggled(ids: ReadonlySet<string>, id: string): ReadonlySet<string> {
  const next = new Set(ids);
  if (!next.delete(id)) next.add(id);
  return next;
}

/** Filters of the calendar on this phone. Hidden calendars are not one of them, the server has those. */
export function useCalendarFilters() {
  const [categoryIds, setCategoryIds] = useState(NONE);
  const [tagIds, setTagIds] = useState(NONE);
  const [focusOnly, setFocusOnly] = useState(false);
  const [query, setQuery] = useState("");

  const matches = useCallback(
    (event: SerializedEvent) => {
      if (categoryIds.size > 0 && !categoryIds.has(event.categoryId)) return false;
      // An event needs every chosen tag, the same as on the web.
      const eventTags = new Set(event.tags.map((tag) => tag.id));
      if (![...tagIds].every((id) => eventTags.has(id))) return false;
      if (focusOnly && !event.isFocusTime) return false;
      const text = query.toLowerCase();
      return (
        event.title.toLowerCase().includes(text) || event.description.toLowerCase().includes(text)
      );
    },
    [categoryIds, tagIds, focusOnly, query],
  );

  return {
    categoryIds,
    toggleCategory: (id: string) => setCategoryIds((ids) => toggled(ids, id)),
    tagIds,
    toggleTag: (id: string) => setTagIds((ids) => toggled(ids, id)),
    focusOnly,
    toggleFocus: () => setFocusOnly((on) => !on),
    query,
    setQuery,
    matches,
    activeCount: categoryIds.size + tagIds.size + Number(focusOnly) + Number(query.length > 0),
    clear: () => {
      setCategoryIds(NONE);
      setTagIds(NONE);
      setFocusOnly(false);
      setQuery("");
    },
  };
}

export type CalendarFilters = ReturnType<typeof useCalendarFilters>;
