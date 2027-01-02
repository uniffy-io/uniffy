import React from "react";
import { getOptionById } from "@features/projects/projectsSerializer";
import { TaskTableRow } from "@features/projects/components/TaskTableRow";
import { isTaskBlocked } from "@features/projects/taskRelations";
import type { TaskRelations } from "@features/projects/taskRelations";
import type { PlainSelectOption } from "@features/projects/projectsSerializer";

/** Matches the web outline: subtasks nest five levels under a top-level task. */
export const MAX_SUBTASK_DEPTH = 5;

type TaskSubtaskRowsProps = {
  parentId: string;
  depth: number;
  relations: TaskRelations;
  projectSlug: string;
  statusOptions: PlainSelectOption[];
  priorityOptions: PlainSelectOption[];
  selecting: boolean;
  selectedIds: string[];
  expanded: string[];
  onOpen: (taskId: string) => void;
  onToggleExpand: (taskId: string) => void;
};

/**
 * The expanded subtasks of one table row. Renders itself again for any child that is expanded too.
 */
export function TaskSubtaskRows({ parentId, depth, ...shared }: TaskSubtaskRowsProps) {
  const {
    relations,
    projectSlug,
    statusOptions,
    priorityOptions,
    selecting,
    selectedIds,
    expanded,
    onOpen,
    onToggleExpand,
  } = shared;
  const children = relations.childrenByParent.get(parentId) ?? [];

  return (
    <>
      {children.map((child) => {
        const counts = relations.subtaskCounts.get(child.id);
        const canExpand = depth < MAX_SUBTASK_DEPTH && !!counts;
        const isExpanded = canExpand && expanded.includes(child.id);
        return (
          <React.Fragment key={child.id}>
            <TaskTableRow
              task={child}
              taskKey={`${projectSlug}-${child.number}`}
              depth={depth}
              status={getOptionById(statusOptions, child.status)}
              priorityOptions={priorityOptions}
              selecting={selecting}
              selected={selectedIds.includes(child.id)}
              blocked={isTaskBlocked(child, relations.byId)}
              subtaskTotal={counts?.total ?? 0}
              subtaskDone={counts?.done ?? 0}
              expanded={canExpand ? isExpanded : undefined}
              onPress={onOpen}
              onToggleExpand={onToggleExpand}
            />
            {isExpanded ? (
              <TaskSubtaskRows {...shared} parentId={child.id} depth={depth + 1} />
            ) : null}
          </React.Fragment>
        );
      })}
    </>
  );
}
