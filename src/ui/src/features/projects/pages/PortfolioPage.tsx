import { useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Clock, DownloadSimple, WarningCircle } from "@phosphor-icons/react";
import { useAppSelector } from "@/app/hooks";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { PaneHeader, PaneHeaderBar } from "@/components/ui/pane-header";
import { useDocumentTitle } from "@/shared/hooks/useDocumentTitle";
import { cn } from "@/shared/utils/cn";
import { ProjectsEmptyState } from "@/features/projects/components/ProjectsEmptyState";
import { SidebarDrawerButton } from "@/features/projects/components/layout/SidebarDrawerButton";
import { ExportTasksModal } from "@/features/projects/components/modals/ExportTasksModal";
import { useProjectGroups } from "@/features/projects/hooks/useProjectGroups";
import { selectProjects } from "@/features/projects/store/projectsSlice";
import { ProjectIcon } from "@/features/projects/utils/projectIcons";
import { formatMinutes } from "@/features/projects/utils/timeFormatting";
import {
  HEALTH_CONFIG,
  computeHealth,
  projectStats,
} from "@/features/projects/utils/projectHealth";

export function PortfolioPage() {
  useDocumentTitle("Portfolio");
  const navigate = useNavigate();
  const projects = useAppSelector(selectProjects);
  const { shades } = useProjectGroups();
  const projectsListed = useAppSelector((state) => state.projects.projectsListed);
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [isExportOpen, setIsExportOpen] = useState(false);
  // A project that left the list (deleted, access removed) drops out of the selection.
  const selectedIds = useMemo(
    () => projects.filter((project) => selected.has(project.id)).map((project) => project.id),
    [projects, selected],
  );
  const selecting = selectedIds.length > 0;

  const toggleSelected = (projectId: string, checked: boolean) => {
    setSelected((previous) => {
      const next = new Set(previous);
      if (checked) next.add(projectId);
      else next.delete(projectId);
      return next;
    });
  };

  const projectCards = useMemo(
    () => projects.map((project) => ({ project, stats: projectStats(project) })),
    [projects],
  );

  return (
    <div className="flex h-full flex-col">
      <PaneHeader>
        <PaneHeaderBar leading={<SidebarDrawerButton />} title="Portfolio" hideTitle>
          {projects.length > 0 && (
            <>
              <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
                {selecting
                  ? `${selectedIds.length} of ${projects.length} selected`
                  : `${projects.length} project${projects.length !== 1 ? "s" : ""}`}
              </span>
              <Button
                variant="ghost"
                size="xs"
                className="h-7"
                onClick={() =>
                  setSelected(
                    selecting ? new Set() : new Set(projects.map((project) => project.id)),
                  )
                }
              >
                {selecting ? "Clear" : "Select all"}
              </Button>
              <Button
                size="xs"
                className="h-7 gap-1.5"
                disabled={!selecting}
                onClick={() => setIsExportOpen(true)}
                title={selecting ? undefined : "Select projects to export their tasks"}
              >
                <DownloadSimple size={14} />
                {selecting ? `Export ${selectedIds.length}` : "Export"}
              </Button>
            </>
          )}
        </PaneHeaderBar>
      </PaneHeader>

      <div className="min-h-0 flex-1 overflow-y-auto p-3 md:p-4">
        {projects.length === 0 ? (
          projectsListed && <ProjectsEmptyState />
        ) : (
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
            {projectCards.map(({ project, stats }) => {
              const health = computeHealth(stats);
              const healthConfig = HEALTH_CONFIG[health];

              return (
                <Card
                  key={project.id}
                  className={cn(
                    "group p-4 cursor-pointer transition-shadow duration-150 hover:shadow-edge-strong",
                    selected.has(project.id) && "bg-primary/5 shadow-edge-primary",
                  )}
                  onClick={() => navigate(`/projects/${project.id}`)}
                >
                  <div className="flex items-center gap-3 mb-3">
                    <div
                      className={cn(
                        "shrink-0 transition-opacity",
                        !selecting &&
                          "md:opacity-0 md:group-hover:opacity-100 md:group-focus-within:opacity-100",
                      )}
                      onClick={(event) => event.stopPropagation()}
                    >
                      <Checkbox
                        aria-label={`Select ${project.name}`}
                        checked={selected.has(project.id)}
                        onChange={(event) => toggleSelected(project.id, event.target.checked)}
                      />
                    </div>
                    <ProjectIcon
                      icon={project.icon}
                      size={20}
                      weight="duotone"
                      className="shrink-0"
                      color={shades[project.id]}
                    />
                    <div className="flex-1 min-w-0">
                      <h3 className="text-sm font-medium text-foreground truncate">
                        {project.name}
                      </h3>
                      <p className="text-xs text-muted-foreground">
                        {stats.totalTasks} task{stats.totalTasks !== 1 ? "s" : ""}
                      </p>
                    </div>
                    <span
                      className={cn(
                        "text-[10px] font-medium px-2 py-0.5 rounded-full shrink-0",
                        healthConfig.className,
                      )}
                    >
                      {healthConfig.label}
                    </span>
                  </div>

                  {stats.totalTasks > 0 && (
                    <div className="h-1.5 bg-muted rounded-full overflow-hidden mb-3">
                      <div
                        className="h-full bg-primary rounded-full transition-all"
                        style={{ width: `${stats.completionPct}%` }}
                      />
                    </div>
                  )}

                  <div className="flex items-center gap-3 text-xs text-muted-foreground flex-wrap">
                    <span>
                      {stats.completedTasks}/{stats.totalTasks} done ({stats.completionPct}%)
                    </span>

                    {stats.overdueTasks > 0 && (
                      <span className="flex items-center gap-0.5 text-red-500">
                        <WarningCircle size={10} weight="fill" />
                        {stats.overdueTasks} overdue
                      </span>
                    )}

                    {stats.totalEstimated > 0 && (
                      <span
                        className={cn(
                          "flex items-center gap-0.5",
                          stats.totalSpent > stats.totalEstimated
                            ? "text-red-500"
                            : "text-muted-foreground",
                        )}
                      >
                        <Clock size={10} />
                        {formatMinutes(stats.totalSpent)} / {formatMinutes(stats.totalEstimated)}
                      </span>
                    )}
                  </div>
                </Card>
              );
            })}
          </div>
        )}
      </div>

      {isExportOpen && (
        <ExportTasksModal projectIds={selectedIds} onClose={() => setIsExportOpen(false)} />
      )}
    </div>
  );
}
