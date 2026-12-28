import { useCallback, useEffect, useState } from "react";
import { Outlet, useNavigate } from "react-router-dom";
import { Group, Panel } from "react-resizable-panels";
import { Kanban } from "@phosphor-icons/react";
import { ContentType } from "@uniffy/proto/common/v1/common_pb";
import { useAppDispatch, useAppSelector } from "@/app/hooks";
import { AppHeader } from "@/components/layout/AppHeader";
import {
  CollapsibleSidebarRail,
  type SidebarSection,
} from "@/components/layout/CollapsibleSidebarRail";
import { Drawer } from "@/components/ui/drawer";
import { PaneSeparator } from "@/components/ui/pane-separator";
import { movesAccess } from "@/features/notifications/contentAccessEmitter";
import { useContentAccessRefetch } from "@/features/notifications/hooks/useContentAccessRefetch";
import { CreateProjectModal } from "@/features/projects/components/modals/CreateProjectModal";
import { ProjectsSidebar } from "@/features/projects/components/sidebar/ProjectsSidebar";
import { LAYOUT } from "@/features/projects/constants";
import { useProjectsNav } from "@/features/projects/hooks/useProjectsNav";
import { fetchProjects } from "@/features/projects/store/projectsThunks";
import {
  openCreateProjectModal,
  selectIsSidebarDrawerOpen,
  selectIsSidebarOpen,
  setSidebarDrawerOpen,
  toggleSidebar,
} from "@/features/projects/store/projectsUiSlice";
import { selectReviewEligibility, selectTimePolicy } from "@/features/projects/store/timeSlice";
import { fetchReviewEligibility, fetchTimePolicy } from "@/features/projects/store/timeThunks";
import { useShortcutHandlers } from "@/features/settings";
import { useBreakpoint } from "@/shared/hooks/useBreakpoint";
import { cn } from "@/shared/utils/cn";
import { effectiveDayKey } from "@/shared/utils/dateFormatting";
import { loadPanelLayout, savePanelLayout } from "@/shared/utils/panelStorage";

/** The frame around every projects page: the tree stays put while the page beside it changes. */
export function ProjectsShell() {
  const dispatch = useAppDispatch();
  const navigate = useNavigate();
  const { isMobile, isMobileOrTablet } = useBreakpoint();
  const { section, destinations } = useProjectsNav();
  const isZenMode = useAppSelector((state) => state.zenMode.isActive);
  const isSidebarOpen = useAppSelector(selectIsSidebarOpen);
  const isDrawerOpen = useAppSelector(selectIsSidebarDrawerOpen);
  const isCreateProjectModalOpen = useAppSelector(
    (state) => state.projectsUi.isCreateProjectModalOpen,
  );
  const organizationId = useAppSelector((state) => state.auth.currentOrganizationId);
  const policy = useAppSelector(selectTimePolicy);
  const eligibility = useAppSelector(selectReviewEligibility);
  const [defaultLayout] = useState(() => loadPanelLayout("projects"));

  // The list carries the rollups Portfolio shows, and those move while tasks are worked on, so
  // each section reads it again. An organization switch empties the slice.
  useEffect(() => {
    void dispatch(fetchProjects());
  }, [dispatch, organizationId, section]);

  useContentAccessRefetch(ContentType.PROJECT, (changes) => {
    if (changes.some(({ action }) => movesAccess(action))) {
      void dispatch(fetchProjects());
    }
  });

  useEffect(() => {
    if (!policy) void dispatch(fetchTimePolicy());
  }, [dispatch, policy]);

  // One probe of the inbox decides whether Approvals exists for this person.
  const approvals = policy?.approvalsEnabled ?? false;
  useEffect(() => {
    if (approvals && !eligibility.loaded && !eligibility.loading) {
      void dispatch(fetchReviewEligibility(effectiveDayKey(new Date())));
    }
  }, [dispatch, approvals, eligibility.loaded, eligibility.loading]);

  const handleToggleSidebar = useCallback(() => {
    if (isMobile) dispatch(setSidebarDrawerOpen(!isDrawerOpen));
    else dispatch(toggleSidebar());
  }, [dispatch, isMobile, isDrawerOpen]);

  useShortcutHandlers({
    "app.toggleSidebar": handleToggleSidebar,
    "projects.newProject": () => {
      dispatch(openCreateProjectModal());
    },
  });

  const railSections: SidebarSection[] = [
    ...destinations.map(({ id, label, icon, to }) => ({
      id,
      label,
      icon,
      isActive: section === id,
      onClick: () => navigate(to),
    })),
    {
      id: "project",
      label: "Projects",
      icon: Kanban,
      isActive: section === "project",
      onClick: () => navigate("/projects"),
    },
  ];

  const showSidebar = !isZenMode && !isMobile && isSidebarOpen;
  const showRail = !isZenMode && !isMobile && !isSidebarOpen;

  return (
    <>
      <AppHeader />
      <div
        className={cn(
          "relative overflow-hidden bg-background text-foreground",
          "transition-[height] duration-300 ease-in-out",
          isZenMode ? "h-dvh delay-150" : "h-[calc(100dvh-3rem)] delay-0",
        )}
      >
        {showRail && (
          <div className="absolute inset-y-0 left-0 z-30 w-12">
            <CollapsibleSidebarRail onExpand={handleToggleSidebar} sections={railSections}>
              <ProjectsSidebar />
            </CollapsibleSidebarRail>
          </div>
        )}

        <Group
          orientation="horizontal"
          className="flex h-full w-full"
          defaultLayout={defaultLayout}
          onLayoutChange={(layout) => savePanelLayout("projects", layout)}
        >
          {showSidebar && (
            <>
              <Panel
                id="projects-sidebar"
                defaultSize={isMobileOrTablet ? 200 : LAYOUT.SIDEBAR_WIDTH}
                minSize={LAYOUT.SIDEBAR_MIN_WIDTH}
                maxSize={LAYOUT.SIDEBAR_MAX_WIDTH}
                className="overflow-hidden bg-nav"
              >
                <ProjectsSidebar />
              </Panel>
              <PaneSeparator />
            </>
          )}

          <Panel id="projects-main" minSize={isMobileOrTablet ? 100 : 400}>
            <div className={cn("h-full overflow-hidden bg-surface", showRail && "ml-12")}>
              <Outlet />
            </div>
          </Panel>
        </Group>
      </div>

      {isMobile && (
        <Drawer
          open={isDrawerOpen && !isZenMode}
          onClose={() => dispatch(setSidebarDrawerOpen(false))}
          side="left"
          className="w-72"
          ariaLabel="Projects sidebar"
        >
          <ProjectsSidebar />
        </Drawer>
      )}

      {isCreateProjectModalOpen && <CreateProjectModal />}
    </>
  );
}
