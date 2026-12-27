import { useEffect, useMemo, useRef } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { CaretLeft } from "@phosphor-icons/react";
import { useAppDispatch, useAppSelector } from "@/app/hooks";
import {
  PaneBackLink,
  PaneHeader,
  PaneHeaderBar,
  PaneHeaderControls,
} from "@/components/ui/pane-header";
import { useBreakpoint } from "@/shared/hooks/useBreakpoint";
import { useDocumentTitle } from "@/shared/hooks/useDocumentTitle";
import { roleCanView } from "@/shared/utils/contentRoles";
import { SidebarDrawerButton } from "@/features/projects/components/layout/SidebarDrawerButton";
import { TimeReport } from "@/features/projects/components/time/TimeReport";
import {
  selectProjectById,
  selectTasksForProject,
  setCurrentProject,
} from "@/features/projects/store/projectsSlice";
import { fetchProject, fetchProjectTasks } from "@/features/projects/store/projectsThunks";

/** Logged time across one project; anyone who can open the project can read its totals. */
export function ProjectTimePage() {
  const { projectId = "" } = useParams<{ projectId: string }>();
  const navigate = useNavigate();
  const dispatch = useAppDispatch();
  const { isWide } = useBreakpoint();
  const selectProject = useMemo(() => selectProjectById(projectId), [projectId]);
  const project = useAppSelector(selectProject);
  const selectTasks = useMemo(() => selectTasksForProject(projectId), [projectId]);
  const taskCount = useAppSelector(selectTasks).length;
  const loadedForRef = useRef<string | null>(null);

  useDocumentTitle(project ? `${project.name} time` : "Project time");

  useEffect(() => {
    if (!projectId) {
      navigate("/projects", { replace: true });
      return;
    }
    if (loadedForRef.current === projectId) return;
    loadedForRef.current = projectId;
    dispatch(setCurrentProject(projectId));
    if (project) return;
    void dispatch(fetchProject(projectId)).then((result) => {
      // A project the person cannot open rejects; the list is the only safe place to land.
      if (fetchProject.rejected.match(result)) navigate("/projects", { replace: true });
    });
  }, [dispatch, navigate, project, projectId]);

  // Estimates come from the task rows, fetched once the project itself is known to be readable.
  const tasksForRef = useRef<string | null>(null);
  useEffect(() => {
    if (!project) {
      // It was open and has left the list: deleted, or access was taken away.
      if (tasksForRef.current === projectId) navigate("/projects", { replace: true });
      return;
    }
    if (tasksForRef.current === project.id) return;
    tasksForRef.current = project.id;
    if (!roleCanView(project.userRole ?? null)) {
      navigate("/projects", { replace: true });
      return;
    }
    if (taskCount === 0) void dispatch(fetchProjectTasks(project.id));
  }, [dispatch, navigate, project, projectId, taskCount]);

  if (!project) {
    return (
      <PaneHeader>
        <div className="animate-pulse space-y-4 p-4" data-testid="report-loading">
          <div className="h-8 w-64 rounded bg-muted" />
          <div className="h-60 rounded-lg bg-muted" />
        </div>
      </PaneHeader>
    );
  }

  return (
    <TimeReport
      projectId={project.id}
      renderHeader={(controls) => (
        <>
          <PaneHeaderBar
            divided={!isWide}
            title="Time report"
            hideTitle
            leading={
              <>
                <SidebarDrawerButton />
                <PaneBackLink
                  onClick={() => navigate(`/projects/${projectId}`)}
                  className="mr-auto min-w-0 max-w-64 py-1.5"
                >
                  <CaretLeft size={12} className="shrink-0" />
                  <span className="truncate">{project.name}</span>
                </PaneBackLink>
              </>
            }
          >
            {isWide && controls}
          </PaneHeaderBar>
          {!isWide && <PaneHeaderControls>{controls}</PaneHeaderControls>}
        </>
      )}
    />
  );
}
