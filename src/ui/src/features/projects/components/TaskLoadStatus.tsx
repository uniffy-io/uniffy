import { useAppDispatch, useAppSelector } from "@/app/hooks";
import { PageLoader } from "@/components/feedback/PageLoader";
import { Button } from "@/components/ui/button";
import { Notice } from "@/components/ui/notice";
import { selectTaskSet } from "@/features/projects/store/projectsSlice";
import { requestTaskSync } from "@/features/projects/sync/taskSync";

/** Above a view that shows part of its project: how far the load is, or that it stopped. */
export function TaskLoadStatus({ projectId }: { projectId: string }) {
  const dispatch = useAppDispatch();
  const set = useAppSelector(selectTaskSet(projectId));
  if (!set || set.complete) return null;

  if (set.failed) {
    return (
      <div className="shrink-0 px-3 py-2 md:px-4">
        <Notice
          tone="danger"
          testId="tasks-load-failed"
          action={
            <Button
              size="sm"
              variant="outline"
              onClick={() => dispatch(requestTaskSync(projectId))}
            >
              Retry
            </Button>
          }
        >
          {set.received > 0
            ? "Some tasks did not load. Counts and totals are not final."
            : "The tasks did not load."}
        </Notice>
      </div>
    );
  }
  if (set.received === 0) return null;
  return (
    <div
      className="shrink-0 border-b border-border/60 px-3 py-1 text-xs tabular-nums text-muted-foreground md:px-4"
      data-testid="tasks-loading"
    >
      Loading tasks, {set.received.toLocaleString()} so far
    </div>
  );
}

/** In place of an empty state while the rest of the project could still bring matching tasks. */
export function TasksPending({ projectId }: { projectId: string }) {
  const failed = useAppSelector((state) => selectTaskSet(projectId)(state)?.failed ?? false);
  // The status line above the view already says what failed and offers the retry.
  if (failed) return null;
  return <PageLoader className="h-full min-h-0 bg-transparent" delayMs={150} />;
}
