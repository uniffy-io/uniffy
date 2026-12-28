import type { ViewDefinition } from "@uniffy/proto/projects/v1/projects_pb";
import type { SerializedTask } from "@features/projects/projectsSerializer";
import { filterTasks, type FilterContext } from "@features/projects/viewFilter";
import { sortTasks, type SortContext } from "@features/projects/viewSort";

export type ViewContext = FilterContext & SortContext;

/** The tasks a view shows, in the order it shows them. */
export function tasksForView(
  tasks: readonly SerializedTask[],
  { filter, sort }: Pick<ViewDefinition, "filter" | "sort">,
  ctx: ViewContext,
): SerializedTask[] {
  return sortTasks(filterTasks(tasks, filter, ctx), sort, ctx);
}

export function usesTaskOutline(definition: ViewDefinition, narrowed: boolean): boolean {
  return !narrowed && !(definition.layout.case === "table" && definition.layout.value.flat);
}
