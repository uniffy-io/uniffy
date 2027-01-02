import React from "react";
import { TaskTableRow } from "@features/projects/components/TaskTableRow";
import { getOptionById } from "@features/projects/projectsSerializer";
import type { PlainSelectOption, SerializedTask } from "@features/projects/projectsSerializer";
import { isTaskBlocked, parentKeyOf } from "@features/projects/taskRelations";
import type { TaskRelations } from "@features/projects/taskRelations";

/** A task outside of the outline: in a sprint, in the backlog, or without dates. */
export function BacklogTaskRow({
  task,
  relations,
  projectSlug,
  statusOptions,
  priorityOptions,
  showParent = false,
  onPress,
  onMove,
}: {
  task: SerializedTask;
  /** Built from every loaded task, not just the visible ones. */
  relations: TaskRelations;
  projectSlug: string;
  statusOptions: PlainSelectOption[];
  priorityOptions: PlainSelectOption[];
  showParent?: boolean;
  onPress: (taskId: string) => void;
  /** Left out when the project has nowhere else to put the task. */
  onMove?: (task: SerializedTask) => void;
}) {
  const subtasks = relations.subtaskCounts.get(task.id);
  return (
    <TaskTableRow
      task={task}
      taskKey={`${projectSlug}-${task.number}`}
      status={getOptionById(statusOptions, task.status)}
      priorityOptions={priorityOptions}
      blocked={isTaskBlocked(task, relations.byId)}
      parentKey={showParent ? parentKeyOf(task, relations.byId, projectSlug) : null}
      subtaskTotal={subtasks?.total ?? 0}
      subtaskDone={subtasks?.done ?? 0}
      onPress={onPress}
      onMove={onMove}
    />
  );
}
