import { memo, useCallback, useMemo } from "react";
import { Virtuoso } from "react-virtuoso";
import { CaretDown, CaretRight, User, CalendarBlank, Clock } from "@phosphor-icons/react";
import { useAppSelector, useAppDispatch } from "@/app/hooks";
import { cn } from "@/shared/utils/cn";
import { SubjectAvatar } from "@/components/subject";
import { useSubjectResolver } from "@/components/subject/hooks/useSubjectResolver";
import { selectCurrentProject } from "@/features/projects/store/projectsSlice";
import { selectTask, openDetailPanel } from "@/features/projects/store/projectsUiSlice";
import { useFilteredTasks } from "@/features/projects/hooks/useTasks";
import { selectActiveDefinition } from "@/features/projects/store/viewSelectors";
import { toggleDraftCollapsedGroup } from "@/features/projects/store/viewDraftThunks";
import { formatMinutes } from "@/features/projects/utils/timeFormatting";
import { formatDateShort, isOverdue } from "@/shared/utils/dateFormatting";
import { SYSTEM_FIELD_IDS } from "@/features/projects/types";
import { statusPaint, type StatusPaint } from "@/features/projects/utils/statusPaint";
import { SubtaskCount } from "@/features/projects/components/SubtaskCount";
import { TasksPending } from "@/features/projects/components/TaskLoadStatus";
import { useTasksComplete } from "@/features/projects/hooks/useTasksComplete";
import { BlockedBadge } from "@/features/projects/components/BlockedBadge";
import type { Task, SelectOption } from "@/features/projects/types";
import type { Subject } from "@/components/subject/types";

const ROW_HEIGHT = 37;
const ROWS_AHEAD_PX = 400;

const NO_OPTIONS: SelectOption[] = [];

interface AssigneeGroup {
  key: string;
  assigneeId: string | null;
  tasks: Task[];
  totalEstimated: number;
  totalSpent: number;
}

type ResourceRow =
  | { kind: "assignee"; key: string; group: AssigneeGroup; collapsed: boolean }
  | { kind: "task"; key: string; task: Task };

function assigneeGroup(assigneeId: string | null, tasks: Task[]): AssigneeGroup {
  return {
    key: assigneeId ?? "__unassigned__",
    assigneeId,
    tasks,
    totalEstimated: tasks.reduce((sum, task) => sum + (task.estimatedMinutes ?? 0), 0),
    totalSpent: tasks.reduce((sum, task) => sum + (task.timeSpentMinutes ?? 0), 0),
  };
}

function rowKey(_index: number, row: ResourceRow): string {
  return row.key;
}

export function ResourceView() {
  const dispatch = useAppDispatch();
  const project = useAppSelector(selectCurrentProject);
  // Top-level tasks only: a subtask's work is counted through its parent.
  const tasks = useFilteredTasks(project?.id ?? "");
  const projectId = project?.id ?? "";
  const tasksComplete = useTasksComplete();
  const collapsedKeys = useAppSelector(selectActiveDefinition(projectId)).collapsedGroupKeys;
  const collapsedSections = useMemo(() => new Set(collapsedKeys), [collapsedKeys]);

  // Collect all unique assignee IDs
  const allAssigneeIds = useMemo(() => {
    const ids = new Set<string>();
    for (const task of tasks) {
      for (const id of task.assigneeIds) {
        ids.add(id);
      }
    }
    return [...ids];
  }, [tasks]);

  // Resolve assignee IDs to subjects
  const { subjects } = useSubjectResolver(allAssigneeIds);
  const subjectMap = useMemo(() => {
    const map: Record<string, Subject> = {};
    for (const s of subjects) {
      map[s.id] = s;
    }
    return map;
  }, [subjects]);

  const groups = useMemo((): AssigneeGroup[] => {
    const byAssignee = new Map<string, Task[]>();
    const unassigned: Task[] = [];
    for (const task of tasks) {
      if (task.assigneeIds.length === 0) unassigned.push(task);
      for (const assigneeId of task.assigneeIds) {
        const assigned = byAssignee.get(assigneeId);
        if (assigned) assigned.push(task);
        else byAssignee.set(assigneeId, [task]);
      }
    }
    // Busiest first
    const assigned = [...byAssignee]
      .map(([assigneeId, own]) => assigneeGroup(assigneeId, own))
      .sort((a, b) => b.tasks.length - a.tasks.length);
    return unassigned.length > 0 ? [...assigned, assigneeGroup(null, unassigned)] : assigned;
  }, [tasks]);

  const rows = useMemo(
    () =>
      groups.flatMap((group): ResourceRow[] => {
        const collapsed = collapsedSections.has(group.key);
        const header: ResourceRow = { kind: "assignee", key: group.key, group, collapsed };
        if (collapsed) return [header];
        return [
          header,
          ...group.tasks.map((task): ResourceRow => ({
            kind: "task",
            key: `${group.key}-${task.id}`,
            task,
          })),
        ];
      }),
    [groups, collapsedSections],
  );

  const optionsOf = (fieldId: string) =>
    project?.fieldDefinitions.find((f) => f.id === fieldId)?.config.options ?? NO_OPTIONS;
  const statusOptions = optionsOf(SYSTEM_FIELD_IDS.STATUS);
  const priorityOptions = optionsOf(SYSTEM_FIELD_IDS.PRIORITY);
  const statusById = useMemo(
    () =>
      new Map(
        statusOptions.map((option) => [
          option.id,
          { label: option.label, paint: statusPaint(statusOptions, option.id) },
        ]),
      ),
    [statusOptions],
  );
  const priorityById = useMemo(
    () => new Map(priorityOptions.map((option) => [option.id, option])),
    [priorityOptions],
  );

  const toggleSection = useCallback(
    (key: string) => dispatch(toggleDraftCollapsedGroup(projectId, key)),
    [dispatch, projectId],
  );

  const handleTaskClick = useCallback(
    (taskId: string) => {
      dispatch(selectTask(taskId));
      dispatch(openDetailPanel());
    },
    [dispatch],
  );

  const renderRow = useCallback(
    (_index: number, row: ResourceRow) =>
      row.kind === "assignee" ? (
        <AssigneeHeader
          group={row.group}
          subject={row.group.assigneeId ? subjectMap[row.group.assigneeId] : undefined}
          collapsed={row.collapsed}
          onToggle={toggleSection}
        />
      ) : (
        <ResourceTaskRow
          task={row.task}
          status={statusById.get(row.task.status)}
          priority={priorityById.get(row.task.priority)}
          onOpen={handleTaskClick}
        />
      ),
    [subjectMap, toggleSection, statusById, priorityById, handleTaskClick],
  );

  if (!project) return null;

  if (tasks.length === 0) {
    if (!tasksComplete) return <TasksPending projectId={projectId} />;
    return (
      <div className="h-full flex flex-col items-center justify-center p-8">
        <User size={48} className="text-muted-foreground/30 mb-4" />
        <p className="text-sm text-muted-foreground">
          No tasks to display. Create tasks and assign them to team members.
        </p>
      </div>
    );
  }

  return (
    <Virtuoso
      className="h-full"
      data={rows}
      computeItemKey={rowKey}
      itemContent={renderRow}
      defaultItemHeight={ROW_HEIGHT}
      increaseViewportBy={ROWS_AHEAD_PX}
    />
  );
}

function AssigneeHeader({
  group,
  subject,
  collapsed,
  onToggle,
}: {
  group: AssigneeGroup;
  subject: Subject | undefined;
  collapsed: boolean;
  onToggle: (key: string) => void;
}) {
  const complete = useTasksComplete();
  return (
    <button
      type="button"
      onClick={() => onToggle(group.key)}
      aria-expanded={!collapsed}
      className={cn(
        "w-full flex items-center gap-3 px-4 py-2.5 bg-muted/30 hover:bg-muted/50 transition-colors text-left",
        collapsed && "border-b border-border",
      )}
    >
      {collapsed ? (
        <CaretRight size={14} className="text-muted-foreground shrink-0" />
      ) : (
        <CaretDown size={14} className="text-muted-foreground shrink-0" />
      )}

      {subject ? (
        <SubjectAvatar subject={subject} size="sm" />
      ) : (
        <div className="w-6 h-6 rounded-full bg-muted flex items-center justify-center shrink-0">
          <User size={12} className="text-muted-foreground" />
        </div>
      )}

      <span className="text-sm font-medium text-foreground">{subject?.name ?? "Unassigned"}</span>

      <span className="text-xs text-muted-foreground">
        {complete
          ? `${group.tasks.length} task${group.tasks.length !== 1 ? "s" : ""}`
          : `${group.tasks.length}+ tasks`}
      </span>

      {complete && group.totalEstimated > 0 && (
        <span
          className={cn(
            "text-xs shrink-0 ml-auto",
            group.totalSpent > group.totalEstimated ? "text-red-500" : "text-muted-foreground",
          )}
        >
          <Clock size={10} className="inline mr-0.5" />
          {formatMinutes(group.totalSpent)} / {formatMinutes(group.totalEstimated)}
        </span>
      )}
    </button>
  );
}

const ResourceTaskRow = memo(function ResourceTaskRow({
  task,
  status,
  priority,
  onOpen,
}: {
  task: Task;
  status: { label: string; paint: StatusPaint } | undefined;
  priority: SelectOption | undefined;
  onOpen: (taskId: string) => void;
}) {
  const taskOverdue = !task.completedAt && !!task.dueDate && isOverdue(task.dueDate);

  return (
    <div
      className="flex items-center gap-3 px-4 pl-12 py-2 border-b border-border/50 hover:bg-muted/20 cursor-pointer transition-colors"
      onClick={() => onOpen(task.id)}
    >
      {/* Status dot */}
      {status && (
        <span
          className="w-2 h-2 rounded-full shrink-0"
          style={{
            background: status.paint.gradient,
          }}
          title={status.label}
        />
      )}

      {/* Title */}
      <span
        className={cn(
          "text-sm flex-1 truncate",
          task.completedAt && "text-muted-foreground line-through",
        )}
      >
        {task.title}
      </span>
      <BlockedBadge task={task} variant="icon" />

      <SubtaskCount task={task} className="rounded bg-muted px-1.5 py-0.5" />

      {/* Priority */}
      {priority && (
        <span
          className="text-[10px] px-1.5 py-0.5 rounded font-medium shrink-0"
          style={{
            backgroundColor: `${priority.color}15`,
            color: priority.color,
          }}
        >
          {priority.label}
        </span>
      )}

      {/* Due date */}
      {task.dueDate && (
        <span
          className={cn(
            "flex items-center gap-1 text-xs shrink-0",
            taskOverdue ? "text-red-500" : "text-muted-foreground",
          )}
        >
          <CalendarBlank size={10} />
          {formatDateShort(task.dueDate)}
        </span>
      )}

      {/* Time */}
      {((task.estimatedMinutes ?? 0) > 0 || (task.timeSpentMinutes ?? 0) > 0) && (
        <span
          className={cn(
            "text-[10px] shrink-0",
            task.estimatedMinutes &&
              task.timeSpentMinutes &&
              task.timeSpentMinutes > task.estimatedMinutes
              ? "text-red-500"
              : "text-muted-foreground",
          )}
        >
          <Clock size={10} className="inline mr-0.5" />
          {task.timeSpentMinutes ? formatMinutes(task.timeSpentMinutes) : "0m"}
          {task.estimatedMinutes ? ` / ${formatMinutes(task.estimatedMinutes)}` : ""}
        </span>
      )}
    </div>
  );
});
