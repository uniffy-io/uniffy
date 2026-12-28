import { useState, useCallback, useEffect } from "react";
import { Group, Panel } from "react-resizable-panels";
import { PaneSeparator } from "@/components/ui/pane-separator";
import { Kanban } from "@phosphor-icons/react";
import { useAppSelector, useAppDispatch } from "@/app/hooks";
import { loadPanelLayout, savePanelLayout } from "@/shared/utils/panelStorage";
import { useBreakpoint } from "@/shared/hooks/useBreakpoint";
import { TaskLoadStatus, TasksPending } from "@/features/projects/components/TaskLoadStatus";
import { LAYOUT } from "@/features/projects/constants";
import { SidebarDrawerButton } from "@/features/projects/components/layout/SidebarDrawerButton";
import { ProjectHeader } from "@/features/projects/components/header/ProjectHeader";
import { TableView } from "@/features/projects/components/views/table/TableView";
import { BoardView } from "@/features/projects/components/views/board/BoardView";
import { RoadmapView } from "@/features/projects/components/views/roadmap/RoadmapView";
import { BacklogView } from "@/features/projects/components/backlog/BacklogView";
import { DependencyGraphView } from "@/features/projects/components/views/graph/DependencyGraphView";
import { ResourceView } from "@/features/projects/components/views/resources/ResourceView";
import { TaskDetailModal } from "@/features/projects/components/detail/TaskDetailModal";
import { TaskDetailPanel } from "@/features/projects/components/detail/TaskDetailPanel";
import { useProjectPermission } from "@/features/projects/hooks/useProjectPermissions";
import { CreateTaskModal } from "@/features/projects/components/modals/CreateTaskModal";
import { fetchSprints } from "@/features/projects/store/sprintsThunks";
import { fetchMembers } from "@/features/admin";
import {
  selectIsDetailPanelOpen,
  selectSelectedTaskId,
  closeDetailPanel,
  selectTask,
} from "@/features/projects/store/projectsUiSlice";
import {
  selectCurrentProject,
  selectProjects,
  selectTaskSet,
} from "@/features/projects/store/projectsSlice";
import { selectActiveDefinition, selectActiveView } from "@/features/projects/store/viewSelectors";
import { ProjectsEmptyState } from "@/features/projects/components/ProjectsEmptyState";
import type { TaskOpenView } from "@/features/projects/utils/taskPath";
import type { TaskDetail } from "@/features/projects/hooks/useTaskDetail";

export function ProjectsLayout({
  taskView,
  taskDetail,
}: {
  taskView: TaskOpenView;
  taskDetail: TaskDetail;
}) {
  const dispatch = useAppDispatch();
  const { isMobileOrTablet } = useBreakpoint();
  const isDetailPanelOpen = useAppSelector(selectIsDetailPanelOpen);
  const selectedTaskId = useAppSelector(selectSelectedTaskId);
  const currentProject = useAppSelector(selectCurrentProject);
  const currentProjectId = currentProject?.id;
  const activeView = useAppSelector(selectActiveView(currentProjectId ?? ""));
  const viewType = useAppSelector(selectActiveDefinition(currentProjectId ?? "")).layout.type;
  // Keyed by view so a switch between two views of one layout starts from fresh layout state.
  const viewKey = activeView?.id ?? viewType;
  const isCreateTaskModalOpen = useAppSelector((state) => state.projectsUi.isCreateTaskModalOpen);
  const { canEdit: canEditProject } = useProjectPermission();

  // From the first page on, the view fills up as tasks arrive.
  const awaitsTasks = useAppSelector((state) => {
    const set = selectTaskSet(currentProjectId ?? "")(state);
    return !set || (!set.complete && set.received === 0);
  });

  // Fetch sprints whenever the current project changes
  useEffect(() => {
    if (currentProjectId) {
      dispatch(fetchSprints(currentProjectId));
    }
  }, [currentProjectId, dispatch]);

  // Load organization members for assignee display
  const membersFetched = useAppSelector((state) => state.admin.membersFetched);
  const membersLoading = useAppSelector((state) => state.admin.membersLoading);
  useEffect(() => {
    if (!membersFetched && !membersLoading) {
      dispatch(fetchMembers());
    }
  }, [dispatch, membersFetched, membersLoading]);

  const [defaultLayout] = useState(() => loadPanelLayout("projects-detail"));

  const handleLayoutChange = useCallback((layout: Record<string, number>) => {
    savePanelLayout("projects-detail", layout);
  }, []);

  const useModalForDetail = isMobileOrTablet || taskView === "modal";

  const showDetailPanel =
    taskView !== "page" &&
    isDetailPanelOpen &&
    selectedTaskId &&
    taskDetail.task?.id === selectedTaskId;

  const handleCloseDetailPanel = () => {
    dispatch(closeDetailPanel());
    dispatch(selectTask(null));
  };

  return (
    <>
      <Group
        orientation="horizontal"
        className="flex h-full w-full"
        defaultLayout={defaultLayout}
        onLayoutChange={handleLayoutChange}
      >
        <Panel
          id="projects-view"
          minSize={isMobileOrTablet ? 100 : 400}
          className="flex flex-col overflow-hidden"
        >
          {currentProject ? (
            <div className="flex h-full flex-col overflow-hidden bg-surface">
              <ProjectHeader project={currentProject} />
              <TaskLoadStatus projectId={currentProject.id} />
              <div className="flex-1 overflow-hidden">
                {awaitsTasks ? (
                  <TasksPending projectId={currentProject.id} />
                ) : (
                  <>
                    {viewType === "table" && <TableView key={viewKey} />}
                    {viewType === "board" && <BoardView key={viewKey} />}
                    {viewType === "roadmap" && <RoadmapView key={viewKey} />}
                    {viewType === "backlog" && <BacklogView key={viewKey} />}
                    {viewType === "graph" && <DependencyGraphView key={viewKey} />}
                    {viewType === "resources" && <ResourceView key={viewKey} />}
                  </>
                )}
              </div>
            </div>
          ) : (
            <NoProjectSelected />
          )}
        </Panel>

        {showDetailPanel && !useModalForDetail && (
          <>
            <PaneSeparator />

            <Panel
              id="projects-detail"
              defaultSize={LAYOUT.DETAIL_PANEL_WIDTH}
              minSize={LAYOUT.DETAIL_PANEL_MIN_WIDTH}
              maxSize={LAYOUT.DETAIL_PANEL_MAX_WIDTH}
              className="bg-background"
            >
              <TaskDetailPanel taskId={selectedTaskId} detail={taskDetail} view={taskView} />
            </Panel>
          </>
        )}
      </Group>

      {showDetailPanel && useModalForDetail && selectedTaskId && (
        <TaskDetailModal
          taskId={selectedTaskId}
          detail={taskDetail}
          onClose={handleCloseDetailPanel}
          view={taskView}
        />
      )}

      {isCreateTaskModalOpen && canEditProject && <CreateTaskModal />}
    </>
  );
}

function NoProjectSelected() {
  const { isMobile } = useBreakpoint();
  const projects = useAppSelector(selectProjects);

  return (
    <div className="flex h-full flex-col bg-background">
      {isMobile && (
        <div className="px-3 py-2">
          <SidebarDrawerButton />
        </div>
      )}

      {projects.length === 0 ? (
        <ProjectsEmptyState />
      ) : (
        <div className="flex-1 flex flex-col items-center justify-center p-8">
          <div className="text-center max-w-md">
            <div className="mb-4 flex justify-center">
              <Kanban size={48} weight="duotone" className="text-muted-foreground" />
            </div>
            <h2 className="text-xl font-semibold text-foreground mb-2">No Project Selected</h2>
            <p className="text-sm text-muted-foreground">
              Select a project from the sidebar or create a new one to get started.
            </p>
          </div>
        </div>
      )}
    </div>
  );
}
