import { useContext } from "react";
import { CaretDoubleLeft, CaretDoubleRight, Plus } from "@phosphor-icons/react";
import { useAppDispatch, useAppSelector } from "@/app/hooks";
import { SidebarNavRow } from "@/components/layout/SidebarNavRow";
import { SidebarOverlayContext } from "@/components/layout/SidebarOverlayContext";
import { PaneIconButton } from "@/components/ui/pane-header";
import { ProjectsListSkeleton } from "@/features/projects/components/layout/ProjectsListSkeleton";
import { useProjectGroups } from "@/features/projects/hooks/useProjectGroups";
import { useProjectsNav } from "@/features/projects/hooks/useProjectsNav";
import { selectCurrentProjectId } from "@/features/projects/store/projectsSlice";
import {
  openCreateProjectModal,
  setSidebarDrawerOpen,
  toggleSidebar,
} from "@/features/projects/store/projectsUiSlice";
import { ProjectIcon } from "@/features/projects/utils/projectIcons";
import { useBreakpoint } from "@/shared/hooks/useBreakpoint";

export function ProjectsSidebar() {
  const dispatch = useAppDispatch();
  const isOverlay = useContext(SidebarOverlayContext);
  const { isMobile } = useBreakpoint();
  const { section, destinations } = useProjectsNav();
  const { groups, shades } = useProjectGroups();
  const projectsLoading = useAppSelector((state) => state.projects.loading.projects);
  const currentProjectId = useAppSelector(selectCurrentProjectId);

  const closeDrawer = () => dispatch(setSidebarDrawerOpen(false));
  const createProject = () => {
    closeDrawer();
    dispatch(openCreateProjectModal());
  };

  return (
    <div className="flex h-full flex-col" data-testid="projects-nav">
      <div className="flex items-center gap-1 pt-3 pr-3 pb-2 pl-[18px]">
        <span className="min-w-0 flex-1 truncate text-xs font-medium uppercase tracking-wider text-muted-foreground">
          Projects
        </span>
        <PaneIconButton
          onClick={createProject}
          title="New project"
          aria-label="New project"
          className={isMobile ? "mr-8" : undefined}
        >
          <Plus size={16} weight="bold" />
        </PaneIconButton>
        {!isMobile && (
          <PaneIconButton
            active
            onClick={() => dispatch(toggleSidebar())}
            title={isOverlay ? "Pin sidebar" : "Collapse sidebar"}
            aria-label={isOverlay ? "Pin sidebar" : "Collapse sidebar"}
          >
            {isOverlay ? (
              <CaretDoubleRight size={16} weight="bold" />
            ) : (
              <CaretDoubleLeft size={16} weight="bold" />
            )}
          </PaneIconButton>
        )}
      </div>

      <nav className="min-h-0 flex-1 overflow-y-auto pb-3" aria-label="Projects">
        <div className="space-y-px">
          {destinations.map(({ id, label, icon: DestinationIcon, to }) => (
            <SidebarNavRow
              key={id}
              to={to}
              icon={<DestinationIcon />}
              label={label}
              active={section === id}
              onClick={closeDrawer}
              testId={`projects-nav-${id}`}
            />
          ))}
        </div>

        {groups.length === 0 ? (
          projectsLoading ? (
            <div className="px-2 pt-4">
              <ProjectsListSkeleton />
            </div>
          ) : (
            <div className="px-4 py-8 text-center text-xs text-muted-foreground">
              <p>No projects yet</p>
              <button
                type="button"
                className="mt-2 text-primary hover:underline"
                onClick={createProject}
              >
                Create your first project
              </button>
            </div>
          )
        ) : (
          groups.map((group) => (
            <section key={group.id} className="pt-4" aria-label={group.label}>
              <h2 className="px-[18px] pb-1 text-xs text-subtle-foreground">{group.label}</h2>
              <div className="space-y-px">
                {group.projects.map((project) => (
                  <SidebarNavRow
                    key={project.id}
                    to={`/projects/${project.id}`}
                    icon={<ProjectIcon icon={project.icon} color={shades[project.id]} />}
                    label={project.name}
                    active={section === "project" && project.id === currentProjectId}
                    onClick={closeDrawer}
                  />
                ))}
              </div>
            </section>
          ))
        )}
      </nav>
    </div>
  );
}
