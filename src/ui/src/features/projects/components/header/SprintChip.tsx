import { useMemo } from "react";
import type { Sprint, Task } from "@/features/projects/types";
import { formatDateShort } from "@/shared/utils/dateFormatting";

interface SprintChipProps {
  sprint: Sprint;
  /** Null until the project's tasks are all in, so a count never climbs while they load. */
  tasks: readonly Task[] | null;
  showEndDate: boolean;
}

/** The running sprint and how far along it is. */
export function SprintChip({ sprint, tasks, showEndDate }: SprintChipProps) {
  const progress = useMemo(() => {
    if (!tasks) return null;
    const planned = tasks.filter((task) => task.sprintId === sprint.id);
    return { total: planned.length, done: planned.filter((task) => task.completedAt).length };
  }, [tasks, sprint.id]);
  const range =
    sprint.startDate && sprint.endDate
      ? `${formatDateShort(sprint.startDate)} to ${formatDateShort(sprint.endDate)}`
      : null;

  return (
    <span
      className="inline-flex h-6 shrink-0 items-center gap-1.5 rounded-full bg-primary/10 px-2.5 text-xs tabular-nums text-muted-foreground"
      title={[sprint.name, range, progress && `${progress.done} of ${progress.total} tasks done`]
        .filter(Boolean)
        .join(", ")}
      data-testid="sprint-chip"
    >
      <span className="max-w-32 truncate font-medium text-primary">{sprint.name}</span>
      {progress && (
        <span>
          {progress.done}/{progress.total}
        </span>
      )}
      {showEndDate && sprint.endDate && <span>ends {formatDateShort(sprint.endDate)}</span>}
    </span>
  );
}
