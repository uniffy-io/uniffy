import React, { useCallback, useMemo, useState } from "react";
import { CheckCircle, Kanban, Play, Plus } from "phosphor-react-native";
import { ActionSheet } from "@shared/components/ActionSheet";
import type { ActionItem } from "@shared/components/ActionSheet";
import { EmptyState } from "@shared/components/EmptyState";
import { HEADER_ICONS } from "@shared/components/headerIcons";
import { ListRow } from "@shared/components/ListRow";
import { LoadingState } from "@shared/components/LoadingState";
import { NoMatches } from "@shared/components/NoMatches";
import { ScreenList } from "@shared/components/ScreenList";
import { SectionHeader } from "@shared/components/SectionHeader";
import { confirmDestructive } from "@shared/lib/confirmDestructive";
import { readState } from "@shared/lib/failedRead";
import { SPACE } from "@theme/tokens";
import { useProjectSprints } from "@features/projects/useProjects";
import {
  useCompleteSprint,
  useDeleteSprint,
  useMoveTasksToSprint,
  useStartSprint,
} from "@features/projects/useProjectMutations";
import { BacklogTaskRow } from "@features/projects/components/BacklogTaskRow";
import { SprintCompleteSheet } from "@features/projects/components/SprintCompleteSheet";
import { SprintCreateSheet } from "@features/projects/components/SprintCreateSheet";
import { SprintHeader } from "@features/projects/components/SprintHeader";
import { SprintPickerSheet } from "@features/projects/components/SprintPickerSheet";
import type { TaskRelations } from "@features/projects/taskRelations";
import type {
  PlainSelectOption,
  SerializedProject,
  SerializedSprint,
  SerializedTask,
} from "@features/projects/projectsSerializer";

const NO_SPRINTS: SerializedSprint[] = [];

type BacklogItem =
  | {
      kind: "sprint";
      key: string;
      sprint: SerializedSprint;
      tasks: SerializedTask[];
      folded: boolean;
    }
  | { kind: "unplanned"; key: string }
  | { kind: "closed"; key: string; count: number }
  | { kind: "create"; key: string }
  | { kind: "backlog"; key: string; count: number }
  | { kind: "empty"; key: string }
  | { kind: "task"; key: string; task: SerializedTask };

type ProjectBacklogViewProps = {
  controlRow: React.ReactElement;
  /** A line about the result, above the first sprint. */
  note?: React.ReactElement | null;
  project: SerializedProject;
  tasks: SerializedTask[];
  /**
   * Every task in the project, search and filters ignored. Sprint membership is
   * a property of the sprint, not of what is on screen, so closing a sprint has
   * to carry over the tasks a filter is hiding as well.
   */
  allTasks: SerializedTask[];
  relations: TaskRelations;
  statusOptions: PlainSelectOption[];
  priorityOptions: PlainSelectOption[];
  narrowed: boolean;
  /** Said when the search and the filters leave nothing. */
  noMatches: string;
  canEdit: boolean;
  onOpenTask: (taskId: string) => void;
};

export function ProjectBacklogView({
  controlRow,
  note,
  project,
  tasks: visibleTasks,
  allTasks,
  relations,
  statusOptions,
  priorityOptions,
  narrowed,
  noMatches,
  canEdit,
  onOpenTask,
}: ProjectBacklogViewProps) {
  const projectId = project.id;
  const sprintsQuery = useProjectSprints(projectId);

  const startSprint = useStartSprint();
  const completeSprint = useCompleteSprint();
  const deleteSprint = useDeleteSprint();
  const moveTasks = useMoveTasksToSprint();

  const [showClosed, setShowClosed] = useState(false);
  // A closed sprint is history and one without tasks has nothing to show, so they start folded.
  const [flipped, setFlipped] = useState<string[]>([]);
  const [creating, setCreating] = useState(false);
  const [menuSprintId, setMenuSprintId] = useState<string | null>(null);
  const [completingId, setCompletingId] = useState<string | null>(null);
  const [movingTask, setMovingTask] = useState<SerializedTask | null>(null);

  // Sprint planning is done in terms of top-level work; a subtask rides with
  // its parent rather than being planned on its own.
  const tasks = useMemo(() => visibleTasks.filter((t) => !t.parentId), [visibleTasks]);
  const plannableTasks = useMemo(() => allTasks.filter((t) => !t.parentId), [allTasks]);
  const sprints = sprintsQuery.data ?? NO_SPRINTS;
  const openSprints = useMemo(() => sprints.filter((s) => s.status !== "closed"), [sprints]);
  const plannedSprints = useMemo(
    () => sprints.filter((s) => s.status === "planned").sort((a, b) => a.sortOrder - b.sortOrder),
    [sprints],
  );

  const items = useMemo<BacklogItem[]>(() => {
    const list: BacklogItem[] = [];
    const taskItems = (group: SerializedTask[]) =>
      group.map((task) => ({ kind: "task" as const, key: task.id, task }));
    const addSprint = (sprint: SerializedSprint) => {
      const inSprint = (task: SerializedTask) => task.sprintId === sprint.id;
      const own = tasks.filter(inSprint);
      if (narrowed && own.length === 0) return;
      // A search narrows the rows. How far the sprint is stays the truth about the whole sprint.
      const planned = plannableTasks.filter(inSprint);
      const startsFolded = sprint.status === "closed" || planned.length === 0;
      const folded = startsFolded !== flipped.includes(sprint.id);
      list.push({ kind: "sprint", key: `sprint:${sprint.id}`, sprint, tasks: planned, folded });
      if (folded) return;
      if (own.length > 0) list.push(...taskItems(own));
      else list.push({ kind: "unplanned", key: `unplanned:${sprint.id}` });
    };

    sprints.filter((sprint) => sprint.status === "active").forEach(addSprint);
    plannedSprints.forEach(addSprint);
    if (canEdit && !narrowed) list.push({ kind: "create", key: "create" });

    // Tasks of closed sprints are part of the backlog below, so no match gets lost with them.
    const closed = narrowed ? [] : sprints.filter((sprint) => sprint.status === "closed");
    if (closed.length > 0) {
      list.push({ kind: "closed", key: "closed", count: closed.length });
      if (showClosed) closed.forEach(addSprint);
    }

    // A task left behind in a closed sprint is unplanned work, so the backlog is
    // where it belongs on this screen.
    const openIds = new Set(openSprints.map((sprint) => sprint.id));
    const backlog = tasks.filter((task) => !task.sprintId || !openIds.has(task.sprintId));
    if (backlog.length > 0 || !narrowed) {
      list.push({ kind: "backlog", key: "backlog", count: backlog.length });
    }
    if (backlog.length === 0 && (!narrowed || list.length === 0)) {
      list.push({ kind: "empty", key: "empty" });
    }
    // A closed sprint may show the same task further up.
    list.push(...taskItems(backlog).map((item) => ({ ...item, key: `backlog:${item.key}` })));
    return list;
  }, [
    sprints,
    openSprints,
    plannedSprints,
    tasks,
    plannableTasks,
    narrowed,
    flipped,
    showClosed,
    canEdit,
  ]);

  const busy =
    startSprint.isPending ||
    completeSprint.isPending ||
    deleteSprint.isPending ||
    moveTasks.isPending;

  const toggleSprint = (id: string) =>
    setFlipped((prev) => (prev.includes(id) ? prev.filter((key) => key !== id) : [...prev, id]));

  /** Moves the unfinished work first, so the sprint only closes once it is empty. */
  const finishSprint = (sprintId: string, moves: { taskId: string; sprintId: string | null }[]) => {
    const close = () =>
      completeSprint.mutate({ projectId, sprintId }, { onSuccess: () => setCompletingId(null) });
    if (moves.length === 0) {
      close();
      return;
    }
    moveTasks.mutate({ projectId, moves }, { onSuccess: close });
  };

  const completing = sprints.find((sprint) => sprint.id === completingId);
  const menuSprint = sprints.find((sprint) => sprint.id === menuSprintId);
  const canMove = canEdit && openSprints.length > 0;
  const moveTask = useCallback((task: SerializedTask) => setMovingTask(task), []);

  const active = sprints.find((sprint) => sprint.status === "active");
  // Only one sprint moves on at a time: the active one ends, or the next one begins.
  const upNext = active ?? plannedSprints[0];
  const start = (sprint: SerializedSprint) =>
    startSprint.mutate({ projectId, sprintId: sprint.id });

  const sprintActions = (sprint: SerializedSprint): ActionItem[] => {
    const count = plannableTasks.filter((task) => task.sprintId === sprint.id).length;
    return [
      ...(sprint.status === "planned" && sprint.id !== upNext?.id
        ? [{ icon: Play, label: "Start sprint", onPress: () => start(sprint) }]
        : []),
      ...(sprint.status === "active" && sprint.id !== upNext?.id
        ? [
            {
              icon: CheckCircle,
              label: "Complete sprint",
              onPress: () => setCompletingId(sprint.id),
            },
          ]
        : []),
      {
        icon: HEADER_ICONS.trash,
        label: "Delete",
        isDanger: true,
        onPress: () =>
          confirmDestructive({
            title: "Delete sprint",
            confirmLabel: "Delete sprint",
            message: [
              `"${sprint.name}" will be deleted.`,
              count === 1 && "Its task moves back to the backlog.",
              count > 1 && `Its ${count} tasks move back to the backlog.`,
            ]
              .filter(Boolean)
              .join(" "),
            onConfirm: () => deleteSprint.mutate({ projectId, sprintId: sprint.id }),
          }),
      },
    ];
  };

  const renderItem = ({ item }: { item: BacklogItem }) => {
    switch (item.kind) {
      case "sprint":
        return (
          <SprintHeader
            sprint={item.sprint}
            tasks={item.tasks}
            collapsed={item.folded}
            busy={busy}
            onToggle={() => toggleSprint(item.sprint.id)}
            onStart={
              canEdit && item.sprint === upNext && item.sprint !== active
                ? () => start(item.sprint)
                : undefined
            }
            onComplete={
              canEdit && item.sprint === active ? () => setCompletingId(item.sprint.id) : undefined
            }
            onMore={canEdit ? () => setMenuSprintId(item.sprint.id) : undefined}
          />
        );
      case "unplanned":
        return (
          <ListRow title="No tasks in this sprint yet" muted density="one" separator={false} />
        );
      case "create":
        return <ListRow icon={Plus} title="New sprint" muted onPress={() => setCreating(true)} />;
      case "closed":
        return (
          <SectionHeader
            title="Closed sprints"
            count={item.count}
            collapsed={!showClosed}
            onToggle={() => setShowClosed((prev) => !prev)}
          />
        );
      case "backlog":
        return (
          <SectionHeader title="Backlog" count={item.count} style={{ paddingTop: SPACE.xxl }} />
        );
      case "empty":
        return narrowed ? (
          <NoMatches text={noMatches} />
        ) : (
          <EmptyState
            icon={Kanban}
            title="The backlog is empty"
            text="Tasks that are in no open sprint show up here."
          />
        );
      case "task":
        return (
          <BacklogTaskRow
            task={item.task}
            relations={relations}
            projectSlug={project.slug}
            statusOptions={statusOptions}
            priorityOptions={priorityOptions}
            onPress={onOpenTask}
            onMove={canMove ? moveTask : undefined}
          />
        );
    }
  };

  return (
    <>
      <ScreenList
        data={items}
        keyExtractor={(item) => item.key}
        renderItem={renderItem}
        controlRow={
          <>
            {controlRow}
            {note}
          </>
        }
        state={readState(sprintsQuery)}
        onRetry={sprintsQuery.refetch}
        loading={<LoadingState leading="none" />}
      />

      <SprintCreateSheet
        visible={creating}
        projectId={projectId}
        sprintCount={sprints.length}
        onClose={() => setCreating(false)}
      />

      <ActionSheet
        visible={!!menuSprint}
        onClose={() => setMenuSprintId(null)}
        title={menuSprint?.name ?? ""}
        actions={menuSprint ? sprintActions(menuSprint) : []}
      />

      {completing ? (
        <SprintCompleteSheet
          visible
          onClose={() => setCompletingId(null)}
          sprint={completing}
          incompleteTasks={plannableTasks.filter(
            (task) => task.sprintId === completing.id && !task.completedAt,
          )}
          openSubtasks={
            allTasks.filter(
              (task) => !!task.parentId && task.sprintId === completing.id && !task.completedAt,
            ).length
          }
          plannedSprints={plannedSprints.filter((sprint) => sprint.id !== completing.id)}
          projectSlug={project.slug}
          busy={moveTasks.isPending || completeSprint.isPending}
          onConfirm={(moves) => finishSprint(completing.id, moves)}
        />
      ) : null}

      <SprintPickerSheet
        visible={!!movingTask}
        onClose={() => setMovingTask(null)}
        sprints={openSprints}
        selectedId={movingTask?.sprintId}
        onSelect={(sprintId) => {
          if (movingTask) {
            moveTasks.mutate({ projectId, moves: [{ taskId: movingTask.id, sprintId }] });
          }
        }}
      />
    </>
  );
}
