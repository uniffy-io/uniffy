import { CheckCircle } from "@phosphor-icons/react";
import { useSubtaskProgress } from "@/features/projects/hooks/useSubtaskProgress";
import type { Task } from "@/features/projects/types/project";
import { cn } from "@/shared/utils/cn";

/** Finished and total subtasks of a row; nothing for a task without any. */
export function SubtaskCount({ task, className }: { task: Task; className?: string }) {
  const progress = useSubtaskProgress(task);
  if (!progress) return null;
  const { completed, total } = progress;
  return (
    <span
      className={cn(
        "flex shrink-0 items-center gap-1 text-[10px] text-muted-foreground",
        className,
      )}
      title="Completed subtasks"
    >
      <CheckCircle size={10} className={completed === total ? "text-green-500" : undefined} />
      {completed}/{total}
    </span>
  );
}
