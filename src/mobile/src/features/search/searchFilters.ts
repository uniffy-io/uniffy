import type { ParsedQuery } from "@features/search/searchQuery";

/** Chosen beside the text. The same things typed into it, such as `tag:design`, add up with them. */
export type SearchFilters = { mine: boolean; tags: string[] };

export const NO_FILTERS: SearchFilters = { mine: false, tags: [] };

export function filterCount({ mine, tags }: SearchFilters): number {
  return Number(mine) + tags.length;
}

export function withFilters(parsed: ParsedQuery, { mine, tags }: SearchFilters): ParsedQuery {
  return {
    ...parsed,
    myContentOnly: parsed.myContentOnly || mine,
    tags: [...new Set([...parsed.tags, ...tags])],
  };
}

/** Says above the results why some are missing. */
export function filterLine({ tags, myContentOnly }: ParsedQuery): string {
  return [myContentOnly && "Only what you made", ...tags.map((tag) => `Tag ${tag}`)]
    .filter(Boolean)
    .join(" \u00b7 ");
}
