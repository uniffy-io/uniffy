import type { SearchResultItem, UrnMetadata } from "@uniffy/proto/search/v1/search_pb";
import { SearchResultType } from "@uniffy/proto/search/v1/search_pb";
import type { Domain } from "@core/types";
import type { SerializedTask } from "@features/projects/projectsSerializer";
import { taskUrn } from "@features/projects/taskLabels";
import { domainForType, idFromUrn, nativeRouteFor } from "@shared/lib/contentTypes";

export { idFromUrn };

export interface SerializedSearchResult {
  id: string;
  urn: string;
  title: string;
  domain: Domain | null;
  type: SearchResultType;
  description?: string;
  route?: string;
  /** Folders of notes are notes to the server. */
  isNoteFolder?: boolean;
  tags: string[];
}

/** Which result types a domain-scoped search asks the server for. */
const DOMAIN_TO_TYPES: Record<Domain, SearchResultType[]> = {
  notes: [SearchResultType.NOTE],
  files: [SearchResultType.FILE],
  chat: [SearchResultType.CHAT],
  calendar: [SearchResultType.CALENDAR, SearchResultType.CALENDAR_EVENT],
  projects: [SearchResultType.PROJECT, SearchResultType.TASK],
  agents: [SearchResultType.AGENT, SearchResultType.AGENT_CHAT],
};

export function searchResultToPlain(item: SearchResultItem): SerializedSearchResult {
  const id = idFromUrn(item.urn);
  return {
    id,
    urn: item.urn,
    title: item.title,
    domain: domainForType(item.type),
    type: item.type,
    description: item.description || undefined,
    // `item.url` is a path of the web app, and most of them have no screen here.
    route: nativeRouteFor(item.type, id, item.metadata) ?? undefined,
    isNoteFolder: item.metadata["node_type"] === "FOLDER",
    tags: [...item.tags],
  };
}

/** An item that was found by its urn and not by a search. */
export function resolvedToResult(urn: string, meta: UrnMetadata): SerializedSearchResult {
  const id = idFromUrn(urn);
  const metadata = { ...meta.metadata, node_type: meta.noteNodeType };
  return {
    id,
    urn,
    title: meta.title,
    domain: domainForType(meta.type),
    type: meta.type,
    description: meta.description || undefined,
    route: nativeRouteFor(meta.type, id, metadata) ?? undefined,
    isNoteFolder: meta.noteNodeType === "FOLDER",
    tags: [...meta.contentTags],
  };
}

function taskToResult(task: SerializedTask): SerializedSearchResult {
  return {
    id: task.id,
    urn: taskUrn(task.id),
    title: task.title,
    domain: domainForType(SearchResultType.TASK),
    type: SearchResultType.TASK,
    description: task.description || undefined,
    route: nativeRouteFor(SearchResultType.TASK, task.id) ?? undefined,
    tags: [],
  };
}

/** Puts the task whose key was typed above what the index found. */
export function withNamedTask(
  named: SerializedTask | null,
  found: SerializedSearchResult[],
): SerializedSearchResult[] {
  return named ? [taskToResult(named), ...found.filter((item) => item.id !== named.id)] : found;
}

export function domainToTypeFilters(domain: Domain): SearchResultType[] {
  return DOMAIN_TO_TYPES[domain] ?? [];
}
