import type { Domain } from "@core/types";

export type SearchScope = "all" | Domain;
/** What can be referenced holds people as well, who have no page to search for. */
export type ReferenceScope = SearchScope | "people";

type Scope<T> = { value: T; label: string };

const DOMAIN_SCOPES: readonly Scope<Domain>[] = [
  { value: "notes", label: "Notes" },
  { value: "files", label: "Files" },
  { value: "chat", label: "Chat" },
  { value: "calendar", label: "Calendar" },
  { value: "projects", label: "Projects" },
  { value: "agents", label: "Agents" },
];

export const SEARCH_SCOPES: readonly Scope<SearchScope>[] = [
  { value: "all", label: "All" },
  ...DOMAIN_SCOPES,
];

export const REFERENCE_SCOPES: readonly Scope<ReferenceScope>[] = [
  { value: "all", label: "All" },
  { value: "people", label: "People" },
  ...DOMAIN_SCOPES,
];
