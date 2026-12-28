import { useMemo } from "react";
import { useAppSelector } from "@/app/hooks";
import {
  selectTaskHierarchy,
  selectTasksForProject,
  selectTasksMap,
} from "@/features/projects/store/projectsSlice";
import {
  selectActiveSprint,
  selectSprintsForProject,
} from "@/features/projects/store/sprintsSlice";
import { selectDraftFilter, selectDraftSort } from "@/features/projects/store/viewSelectors";
import { effectiveDayKey } from "@/shared/utils/dateFormatting";
import { getWeekStartsOn } from "@/shared/utils/weekStart";
import { useSubjectResolver } from "@/components/subject/hooks/useSubjectResolver";
import { applyFilters, type FilterContext } from "@/features/projects/utils/filterTasks";
import { personSortIds, sortTasks } from "@/features/projects/utils/sortTasks";
import { taskMatchesSearch } from "@/features/projects/utils/taskSearch";

interface UseFilteredTasksOptions {
  /** When true, subtasks (tasks with a parent) are included in the result. Defaults to false. */
  includeSubtasks?: boolean;
}

/** Everything the view filter needs beyond the task itself, for the given project. */
export function useTaskFilterContext(projectId: string): FilterContext {
  const fieldDefinitions = useAppSelector(
    (state) => state.projects.projects[projectId]?.fieldDefinitions,
  );
  const tasksById = useAppSelector(selectTasksMap);
  const currentUserId = useAppSelector((state) => state.auth.user?.id ?? null);
  const activeSprintId = useAppSelector(
    (state) => selectActiveSprint(projectId)(state)?.id ?? null,
  );
  const hierarchy = useAppSelector(selectTaskHierarchy(projectId));
  const today = effectiveDayKey(new Date());

  const fieldsById = useMemo(
    () => new Map((fieldDefinitions ?? []).map((field) => [field.id, field])),
    [fieldDefinitions],
  );

  return useMemo(
    () => ({
      hierarchy,
      fieldsById,
      lookup: (id: string) => tasksById[id],
      currentUserId,
      activeSprintId,
      today,
      weekStartsOn: getWeekStartsOn(),
    }),
    [hierarchy, fieldsById, tasksById, currentUserId, activeSprintId, today],
  );
}

/** The open view's tasks: its draft filter and sort, plus the transient search. */
export function useFilteredTasks(projectId: string, options: UseFilteredTasksOptions = {}) {
  const { includeSubtasks = false } = options;
  const tasks = useAppSelector(selectTasksForProject(projectId));
  const searchQuery = useAppSelector((state) => state.projectsUi.searchQuery);
  const projectSlug = useAppSelector((state) => state.projects.projects[projectId]?.slug);
  const filter = useAppSelector(selectDraftFilter(projectId));
  const sort = useAppSelector(selectDraftSort(projectId));
  const sprints = useAppSelector(selectSprintsForProject(projectId));
  const ctx = useTaskFilterContext(projectId);

  const personIds = useMemo(
    () => personSortIds(tasks, sort, ctx.fieldsById),
    [tasks, sort, ctx.fieldsById],
  );
  const { subjects: sortSubjects } = useSubjectResolver(personIds);
  const subjectNameById = useMemo(
    () => new Map(sortSubjects.map((subject) => [subject.id, subject.name])),
    [sortSubjects],
  );

  return useMemo(() => {
    let result = includeSubtasks ? tasks.slice() : tasks.filter((t) => !t.parentId);

    if (searchQuery.trim()) {
      result = result.filter((task) => taskMatchesSearch(task, searchQuery, projectSlug));
    }

    result = applyFilters(result, filter, ctx);

    return sortTasks(result, sort, {
      fieldsById: ctx.fieldsById,
      subjectNameById,
      sprints,
      hierarchy: ctx.hierarchy,
      lookup: ctx.lookup,
    });
  }, [
    tasks,
    searchQuery,
    projectSlug,
    filter,
    sort,
    includeSubtasks,
    ctx,
    subjectNameById,
    sprints,
  ]);
}
