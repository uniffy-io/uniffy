import { useCallback, useMemo, useState } from "react";
import { create } from "@bufbuild/protobuf";
import { ViewDefinitionSchema } from "@uniffy/proto/projects/v1/projects_pb";
import { router } from "expo-router";
import { roleCanEdit } from "@shared/permissions/contentRoles";
import { useDirectory } from "@shared/directory/useDirectory";
import { zonedDayKey } from "@shared/lib/zonedTime";
import { useDateTimePrefs } from "@core/datetimePrefs";
import { useAuth } from "@core/providers/AuthContext";
import { useProject, useProjectSprints, useProjectTasks } from "@features/projects/useProjects";
import {
  useBulkUpdateTasks,
  useDropTaskOnGroup,
  useMoveTasks,
} from "@features/projects/useProjectMutations";
import { useProjectViews } from "@features/projects/useProjectViews";
import {
  computeProjectStats,
  getPriorityOptions,
  getStatusOptions,
} from "@features/projects/projectsSerializer";
import type { SerializedTask, SerializedView } from "@features/projects/projectsSerializer";
import { CARD_GAP } from "@features/projects/components/ProjectBoardView";
import { planTaskMove } from "@features/projects/taskOrdering";
import { buildTaskRelations } from "@features/projects/taskRelations";
import { searchTasks } from "@features/projects/taskFilters";
import { TASK_TYPES } from "@features/projects/taskTypes";
import { activeFacetCount, readFacets } from "@features/projects/viewFacets";
import { isDescending } from "@features/projects/viewDefinition";
import { tasksForView, usesTaskOutline } from "@features/projects/viewResults";
import type { ViewContext } from "@features/projects/viewResults";
import { personSortIds } from "@features/projects/viewSort";
import {
  buildTaskGroups,
  dimensionKey,
  dimensionOf,
  isMultiValued,
  personGroupIds,
} from "@features/projects/taskGrouping";
import type { GroupDimension, TaskGroup } from "@features/projects/taskGrouping";
import { useHeaderInset } from "@features/projects/useHeaderInset";
import { useTaskDrag } from "@features/projects/useTaskDrag";
import type { DropTarget } from "@features/projects/useTaskDrag";

/** The layouts built from groups of rows or cards, and so the only ones that drag or select. */
const COLUMN_LAYOUTS: ReadonlySet<SerializedView["layout"]> = new Set(["table", "board"]);

/** Groupings where a drop writes the group's value to the task. */
const DROP_DIMENSIONS: ReadonlySet<GroupDimension["kind"]> = new Set([
  "status",
  "priority",
  "sprint",
  "select",
]);

const STATUS_DIMENSION: GroupDimension = { kind: "status" };
const EMPTY_DEFINITION = create(ViewDefinitionSchema);
const TASK_TYPE_VALUES = TASK_TYPES.map((type) => type.value);

/** The open view of a project: which tasks it shows, how they are grouped, picked and dragged. */
export function useProjectDetailState(id: string, linkedViewId: string | undefined) {
  const [query, setQuery] = useState("");
  const [selectionMode, setSelectionMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  // Keyed by grouping, so switching what the table groups by starts unfolded.
  const [collapsedState, setCollapsedState] = useState<{ dimension: string; keys: string[] }>({
    dimension: "status",
    keys: [],
  });
  // Keyed by project, so a screen reused for another project starts folded.
  const [expansion, setExpansion] = useState<{ projectId: string; taskIds: string[] }>({
    projectId: id,
    taskIds: [],
  });

  const projectQuery = useProject(id);
  const { user } = useAuth();
  const { tasks, complete, failed, retry } = useProjectTasks(id);
  const sprintsQuery = useProjectSprints(id);
  const bulkUpdateTasks = useBulkUpdateTasks();
  const moveTasks = useMoveTasks();
  const dropOnGroup = useDropTaskOnGroup();
  const headerInset = useHeaderInset();

  const project = projectQuery.data;
  const sprints = useMemo(() => sprintsQuery.data ?? [], [sprintsQuery.data]);
  const views = useProjectViews(project, linkedViewId);
  const layout = views.active?.layout ?? "table";
  const definition = views.definition ?? EMPTY_DEFINITION;
  const { timeZone, weekStartsOn } = useDateTimePrefs();
  const today = zonedDayKey(new Date(), timeZone);

  const inColumnView = COLUMN_LAYOUTS.has(layout);
  const selecting = inColumnView && (selectionMode || selectedIds.length > 0);

  const statusOptions = useMemo(() => (project ? getStatusOptions(project) : []), [project]);
  const priorityOptions = useMemo(() => (project ? getPriorityOptions(project) : []), [project]);
  // Progress reads the whole project, not the open view - the header would
  // otherwise claim the project is complete the moment a view shows only Done.
  const stats = useMemo(() => computeProjectStats(tasks), [tasks]);
  // Over every task: a parent or blocker the view leaves out still counts.
  const relations = useMemo(() => buildTaskRelations(tasks), [tasks]);
  const expanded = expansion.projectId === id ? expansion.taskIds : [];

  const facetReading = useMemo(() => readFacets(definition.filter), [definition.filter]);
  const filterCount = activeFacetCount(facetReading.facets) + facetReading.advancedCount;
  const sorted = definition.sort.length > 0;

  const { filter, sort } = definition;
  const fields = useMemo(() => project?.fieldDefinitions ?? [], [project]);
  const fieldsById = useMemo(() => new Map(fields.map((field) => [field.id, field])), [fields]);
  const dimension = useMemo(
    () => dimensionOf(definition.groupBy, fields) ?? STATUS_DIMENSION,
    [definition.groupBy, fields],
  );
  const personIds = useMemo(
    () => [...personSortIds(tasks, sort, fieldsById), ...personGroupIds(tasks, dimension)],
    [tasks, sort, fieldsById, dimension],
  );
  const { byId: directory } = useDirectory(personIds);
  const viewContext = useMemo<ViewContext>(
    () => ({
      relations,
      fieldsById,
      sprints,
      taskTypes: TASK_TYPE_VALUES,
      nameOf: (subjectId) => directory.get(subjectId)?.name,
      currentUserId: user?.id ?? null,
      activeSprintId: sprints.find((sprint) => sprint.status === "active")?.id ?? null,
      today,
      timeZone,
      weekStartsOn,
    }),
    [relations, fieldsById, sprints, directory, user?.id, today, timeZone, weekStartsOn],
  );
  const viewTasks = useMemo(
    () => tasksForView(tasks, { filter, sort }, viewContext),
    [tasks, filter, sort, viewContext],
  );

  const narrowed = query.trim().length > 0 || (definition.filter?.nodes.length ?? 0) > 0;
  const outline = usesTaskOutline(definition, narrowed);
  const visibleTasks = useMemo(() => searchTasks(viewTasks, query), [viewTasks, query]);

  const dimensionId = dimensionKey(dimension);
  const collapsed = useMemo(
    () => (collapsedState.dimension === dimensionId ? collapsedState.keys : []),
    [collapsedState, dimensionId],
  );

  // Search and flat views surface child rows without nesting them under parents.
  const tableGroups = useMemo<TaskGroup[]>(
    () =>
      buildTaskGroups(
        outline ? visibleTasks.filter((t) => !t.parentId) : visibleTasks,
        dimension,
        {
          statusOptions,
          priorityOptions,
          fields,
          sprints,
          taskTypes: TASK_TYPES,
          nameOf: (subjectId) => directory.get(subjectId)?.name ?? "Unknown",
          today,
          weekStartsOn,
        },
        {
          hideEmpty: definition.groupBy?.hideEmpty ?? false,
          descending: !!definition.groupBy && isDescending(definition.groupBy.direction),
        },
      ),
    [
      outline,
      visibleTasks,
      dimension,
      statusOptions,
      priorityOptions,
      fields,
      sprints,
      directory,
      definition.groupBy,
      today,
      weekStartsOn,
    ],
  );
  // The board shows every task as a card, as the web board does.
  const boardTasksByStatus = useMemo(
    () =>
      new Map(
        statusOptions.map((status) => [
          status.id,
          visibleTasks.filter((task) => task.status === status.id),
        ]),
      ),
    [statusOptions, visibleTasks],
  );

  const groupTasks = useCallback(
    (key: string) =>
      layout === "board"
        ? (boardTasksByStatus.get(key) ?? [])
        : (tableGroups.find((group) => group.key === key)?.tasks ?? []),
    [layout, boardTasksByStatus, tableGroups],
  );

  const canEdit = !!project && roleCanEdit(project.userRole);
  // Several values per task, or none a drop could write: the rows stay put.
  const dragDimension =
    layout === "board" || (DROP_DIMENSIONS.has(dimension.kind) && !isMultiValued(dimension));

  const dragColumns = useMemo(() => {
    if (!dragDimension) return [];
    const keys =
      layout === "board" ? statusOptions.map((status) => status.id) : tableGroups.map((g) => g.key);
    return keys.map((key) => ({
      columnKey: key,
      // A collapsed group has no cards on screen, so the only slot it offers
      // is the top of the column - which is what dropping on its header means.
      taskIds:
        layout === "table" && collapsed.includes(key) ? [] : groupTasks(key).map((t) => t.id),
    }));
  }, [dragDimension, layout, statusOptions, tableGroups, collapsed, groupTasks]);

  const handleDrop = useCallback(
    (taskId: string, target: DropTarget) => {
      const task = tasks.find((t) => t.id === taskId);
      if (!task) return;

      const visible = groupTasks(target.columnKey);
      const currentIndex = visible.findIndex((t) => t.id === taskId);
      if (layout === "table") {
        const drop = tableGroups.find((g) => g.key === target.columnKey)?.drop;
        if (!drop) return;
        if (drop.kind !== "status") {
          // Order inside a priority, sprint or custom group is the manual order,
          // which only the status groups edit; a drop there writes the value alone.
          if (currentIndex < 0) dropOnGroup.mutate({ projectId: id, taskId, drop });
          return;
        }
      }

      // Either slot next to where the card already sits leaves it where it is,
      // and in a sorted view the sort, not the drop, decides where it sits.
      if (
        task.status === target.columnKey &&
        (sorted || target.index === currentIndex || target.index === currentIndex + 1)
      ) {
        return;
      }

      // The card is still rendered in its old slot while it is lifted, so the
      // row it lands after is the nearest one above that is not the card itself.
      let above = target.index - 1;
      while (above >= 0 && visible[above].id === taskId) above -= 1;

      const moves = planTaskMove({
        task,
        status: target.columnKey,
        destination: tasks.filter((t) => t.status === target.columnKey),
        after: above >= 0 ? visible[above] : null,
      });
      moveTasks.mutate({ projectId: id, moves });
    },
    [id, layout, sorted, moveTasks, dropOnGroup, tasks, groupTasks, tableGroups],
  );

  const drag = useTaskDrag({
    enabled: canEdit && !selecting && dragDimension,
    axis: layout === "board" ? "horizontal" : "vertical",
    surface: layout,
    insetTop: layout === "table" ? headerInset : 0,
    // Board cards are spaced apart; table rows sit flush against each other.
    itemGap: layout === "board" ? CARD_GAP : 0,
    columns: dragColumns,
    onDrop: handleDrop,
  });

  const clearSelection = useCallback(() => {
    setSelectionMode(false);
    setSelectedIds([]);
  }, []);

  const toggleCollapsed = (groupKey: string) =>
    setCollapsedState({
      dimension: dimensionId,
      keys: collapsed.includes(groupKey)
        ? collapsed.filter((key) => key !== groupKey)
        : [...collapsed, groupKey],
    });

  /**
   * Takes the whole group, and takes it away again once it is all picked - the
   * way to undo an over-eager tap is the same tap.
   */
  const toggleGroup = (groupKey: string) => {
    const groupIds = groupTasks(groupKey).map((t) => t.id);
    if (groupIds.length === 0) return;
    setSelectionMode(true);
    setSelectedIds((prev) => {
      const allPicked = groupIds.every((taskId) => prev.includes(taskId));
      if (allPicked) return prev.filter((taskId) => !groupIds.includes(taskId));
      return [...prev, ...groupIds.filter((taskId) => !prev.includes(taskId))];
    });
  };

  // A subtask in the outline is only picked by hand, as its row can be folded away.
  const shown = layout === "board" ? visibleTasks : tableGroups.flatMap((group) => group.tasks);
  const shownIds = [...new Set(shown.map((task) => task.id))];
  const allSelected =
    shownIds.length > 0 && shownIds.every((taskId) => selectedIds.includes(taskId));
  const toggleAll = () => {
    setSelectionMode(true);
    setSelectedIds(allSelected ? [] : shownIds);
  };

  const openTask = useCallback((taskId: string) => router.push(`/projects/task/${taskId}`), []);

  const toggleExpanded = useCallback(
    (taskId: string) =>
      setExpansion((prev) => {
        const current = prev.projectId === id ? prev.taskIds : [];
        return {
          projectId: id,
          taskIds: current.includes(taskId)
            ? current.filter((t) => t !== taskId)
            : [...current, taskId],
        };
      }),
    [id],
  );

  // A tap opens the task, unless selection mode is on, where it picks instead.
  const openOrSelect = (taskId: string) => {
    if (!selecting) {
      openTask(taskId);
      return;
    }
    setSelectedIds((prev) =>
      prev.includes(taskId) ? prev.filter((t) => t !== taskId) : [...prev, taskId],
    );
  };

  const addTask = (status?: string) =>
    router.push({
      pathname: "/projects/task/create",
      params: status ? { projectId: id, status } : { projectId: id },
    });

  const updateSelected = (changes: {
    status?: string;
    priority?: string;
    assigneeIds?: string[];
  }) =>
    bulkUpdateTasks.mutate(
      { projectId: id, taskIds: selectedIds, ...changes },
      { onSuccess: clearSelection },
    );

  const selectView = (viewId: string) => {
    clearSelection();
    views.select(viewId);
  };

  return {
    id,
    projectQuery,
    project,
    canEdit,
    stats,
    tasks,
    complete,
    failed,
    retry,
    sprints,
    fields,
    relations,
    statusOptions,
    priorityOptions,

    views,
    selectView,
    layout,
    definition,
    dimension,
    filterCount,
    query,
    setQuery,
    narrowed,
    outline,
    visibleTasks,
    tableGroups,
    groupTasks,
    collapsed,
    toggleCollapsed,
    expanded,
    toggleExpanded,

    inColumnView,
    selecting,
    selectedIds,
    startSelecting: () => setSelectionMode(true),
    clearSelection,
    toggleGroup,
    allSelected,
    toggleAll,
    updateSelected,
    updatingSelected: bulkUpdateTasks.isPending,

    drag,
    draggedTask: drag.draggingId ? tasks.find((t) => t.id === drag.draggingId) : undefined,
    openTask,
    openOrSelect,
    addTask,
  };
}

export type ProjectDetailState = ReturnType<typeof useProjectDetailState>;

/** How many of the shown tasks a count line speaks of. */
export function matchingLabel(tasks: readonly SerializedTask[]): string {
  return `${tasks.length} matching task${tasks.length === 1 ? "" : "s"}`;
}
