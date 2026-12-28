import { useCallback, useMemo, useState, type ReactNode } from "react";
import { Virtuoso, type Components } from "react-virtuoso";
import { Plus } from "@phosphor-icons/react";
import { useAppSelector, useAppDispatch } from "@/app/hooks";
import { Button } from "@/components/ui/button";
import { cn } from "@/shared/utils/cn";
import { selectCurrentProject } from "@/features/projects/store/projectsSlice";
import {
  selectSprintsForProject,
  selectActiveSprint,
} from "@/features/projects/store/sprintsSlice";
import { fetchSprints } from "@/features/projects/store/sprintsThunks";
import { useFilteredTasks } from "@/features/projects/hooks/useTasks";
import { useTasksComplete } from "@/features/projects/hooks/useTasksComplete";
import {
  SprintCapacitySync,
  SprintHeader,
} from "@/features/projects/components/backlog/SprintHeader";
import { BacklogTaskRow } from "@/features/projects/components/backlog/BacklogTaskRow";
import {
  buildBacklogRows,
  type BacklogRow,
} from "@/features/projects/components/backlog/backlogRows";
import { CreateSprintModal } from "@/features/projects/components/modals/CreateSprintModal";

const ROW_HEIGHT = 41;
const ROWS_AHEAD_PX = 400;

function PageEdge() {
  return <div className="h-2" />;
}

const LIST_COMPONENTS: Components<BacklogRow> = { Header: PageEdge, Footer: PageEdge };

function rowKey(_index: number, row: BacklogRow): string {
  return row.key;
}

/** Top of a card; the rows below it carry the card's sides and bottom. */
function CardHeader({ closed, children }: { closed: boolean; children: ReactNode }) {
  return (
    <div className="px-4 pt-2">
      <div
        className={cn(
          "overflow-hidden border border-border bg-card",
          closed ? "rounded-lg" : "rounded-t-lg",
        )}
      >
        {children}
      </div>
    </div>
  );
}

function CardRow({ isLast, children }: { isLast: boolean; children: ReactNode }) {
  return (
    <div className="px-4">
      <div
        className={cn(
          "overflow-hidden border-x border-b border-border bg-card",
          isLast && "rounded-b-lg",
        )}
      >
        {children}
      </div>
    </div>
  );
}

export function BacklogView() {
  const dispatch = useAppDispatch();
  const project = useAppSelector(selectCurrentProject);
  const projectId = project?.id ?? "";
  const projectSlug = project?.slug ?? "";
  const [isCreateSprintOpen, setIsCreateSprintOpen] = useState(false);
  const [showClosed, setShowClosed] = useState(false);
  const [collapsedSprintIds, setCollapsedSprintIds] = useState<ReadonlySet<string>>(new Set());

  const tasks = useFilteredTasks(projectId);
  const tasksComplete = useTasksComplete();
  const sprints = useAppSelector(selectSprintsForProject(projectId));
  const activeSprint = useAppSelector(selectActiveSprint(projectId));

  const rows = useMemo(
    () =>
      buildBacklogRows({
        openSprints: [
          ...(activeSprint ? [activeSprint] : []),
          ...sprints.filter((s) => s.status === "planned"),
        ],
        closedSprints: sprints.filter((s) => s.status === "closed"),
        showClosed,
        tasks,
        collapsedSprintIds,
      }),
    [activeSprint, sprints, showClosed, tasks, collapsedSprintIds],
  );

  const toggleSprint = useCallback((sprintId: string) => {
    setCollapsedSprintIds((previous) => {
      const next = new Set(previous);
      if (!next.delete(sprintId)) next.add(sprintId);
      return next;
    });
  }, []);

  const renderRow = useCallback(
    (_index: number, row: BacklogRow) => {
      switch (row.kind) {
        case "sprint":
          return (
            <CardHeader closed={row.collapsed}>
              <SprintHeader
                sprint={row.sprint}
                tasks={row.tasks}
                projectId={projectId}
                projectSlug={projectSlug}
                collapsed={row.collapsed}
                onToggle={toggleSprint}
              />
            </CardHeader>
          );
        case "closed_toggle":
          return (
            <div className="px-4 pt-2">
              <button
                type="button"
                onClick={() => setShowClosed((shown) => !shown)}
                className="flex items-center gap-2 text-sm text-muted-foreground hover:text-foreground transition-colors px-1 py-1"
              >
                {showClosed ? "Hide" : "Show"} closed sprints ({row.count})
              </button>
            </div>
          );
        case "backlog":
          return (
            <CardHeader closed={false}>
              <div className="flex items-center gap-2 px-4 py-3">
                <span className="font-medium text-foreground">Backlog</span>
                <span className="text-xs text-muted-foreground px-1.5 py-0.5 bg-muted rounded-full">
                  {tasksComplete ? row.count : `${row.count}+`}
                </span>
              </div>
            </CardHeader>
          );
        case "task":
          return (
            <CardRow isLast={row.isLast}>
              <BacklogTaskRow
                task={row.task}
                projectId={projectId}
                projectSlug={projectSlug}
                currentSprintId={row.sprintId}
              />
            </CardRow>
          );
        case "empty":
          return (
            <CardRow isLast>
              <div className="px-4 py-8 text-center text-sm text-muted-foreground">
                {!tasksComplete
                  ? "None of its tasks are loaded yet."
                  : row.sprintId === null
                    ? "No tasks in backlog. Create tasks or move them here from a sprint."
                    : "No tasks in this sprint."}
              </div>
            </CardRow>
          );
        case "create_sprint":
          return (
            <div className="px-4 pt-2">
              <Button
                variant="ghost"
                className="w-full border-2 border-dashed border-border hover:border-primary/50 text-muted-foreground justify-center py-6"
                onClick={() => setIsCreateSprintOpen(true)}
              >
                <Plus size={16} className="mr-2" />
                Create Sprint
              </Button>
            </div>
          );
      }
    },
    [projectId, projectSlug, showClosed, toggleSprint, tasksComplete],
  );

  if (!project) return null;

  return (
    <div className="h-full">
      {rows.map((row) =>
        row.kind === "sprint" ? (
          <SprintCapacitySync key={row.key} sprint={row.sprint} tasks={row.tasks} />
        ) : null,
      )}
      <Virtuoso
        className="h-full"
        data={rows}
        components={LIST_COMPONENTS}
        computeItemKey={rowKey}
        itemContent={renderRow}
        defaultItemHeight={ROW_HEIGHT}
        increaseViewportBy={ROWS_AHEAD_PX}
      />

      {isCreateSprintOpen && (
        <CreateSprintModal
          projectId={project.id}
          onClose={() => setIsCreateSprintOpen(false)}
          onCreated={() => dispatch(fetchSprints(project.id))}
        />
      )}
    </div>
  );
}
