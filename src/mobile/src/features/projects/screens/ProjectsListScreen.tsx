import React, { useCallback, useMemo, useState } from "react";
import { Kanban, Lock } from "phosphor-react-native";
import { router } from "expo-router";
import { ActionSheet } from "@shared/components/ActionSheet";
import { ChipRow } from "@shared/components/ChipRow";
import { ControlRow } from "@shared/components/ControlRow";
import { EmptyState } from "@shared/components/EmptyState";
import { HEADER_ICONS } from "@shared/components/headerIcons";
import { ListRow } from "@shared/components/ListRow";
import { LoadingState } from "@shared/components/LoadingState";
import { bookmarkItem, referenceLinkItem } from "@shared/components/menuItems";
import { Screen } from "@shared/components/Screen";
import { ScreenHeader } from "@shared/components/ScreenHeader";
import { ScreenList } from "@shared/components/ScreenList";
import { confirmDestructive } from "@shared/lib/confirmDestructive";
import { readState } from "@shared/lib/failedRead";
import { sanitizeMentionLabel } from "@shared/mentions/mentionLabel";
import { bucketForContent } from "@shared/permissions/contentRoles";
import type { ContentBucket } from "@shared/permissions/contentRoles";
import { useTheme } from "@shared/hooks/useTheme";
import { useAuth } from "@core/providers/AuthContext";
import { useIsBookmarked, useToggleBookmark } from "@features/bookmarks/useBookmarks";
import { useProjectShades, useProjectsList } from "@features/projects/useProjects";
import { useDeleteProject } from "@features/projects/useProjectMutations";
import { usePullRefresh } from "@shared/hooks/usePullRefresh";
import { useReadOnReturn } from "@shared/hooks/useReadOnReturn";
import type { SerializedProject } from "@features/projects/projectsSerializer";
import { projectStats, tasksDoneLabel } from "@features/projects/projectsSerializer";
import { ProjectTile } from "@features/projects/components/ProjectIcon";

type ProjectScope = "all" | ContentBucket;

// Web narrows to personal/organization only, which leaves a project someone
// shared directly with you reachable from "All" alone. The extra chip keeps
// every project in reach without changing what the shared buckets mean.
const SCOPES: { value: ProjectScope; label: string }[] = [
  { value: "all", label: "All" },
  { value: "personal", label: "Personal" },
  { value: "shared", label: "Shared" },
  { value: "organization", label: "Organization" },
];

const EMPTY_SCOPE: Record<ContentBucket, { title: string; text: string }> = {
  personal: { title: "No personal projects yet", text: "Projects only you can open show up here." },
  shared: {
    title: "Nothing shared with you yet",
    text: "Projects that others share show up here.",
  },
  organization: {
    title: "No organization projects yet",
    text: "Projects the whole organization can open show up here.",
  },
};

function newProject() {
  router.push("/projects/create");
}

function projectSheetSubtitle(project: SerializedProject): string {
  const tasks = tasksDoneLabel(projectStats(project));
  if (project.memberCount === 0) return tasks;
  return `${tasks}, ${project.memberCount} member${project.memberCount === 1 ? "" : "s"}`;
}

const ProjectRow = React.memo(function ProjectRow({
  project,
  shade,
  onPress,
  onMore,
}: {
  project: SerializedProject;
  shade: string | undefined;
  onPress: (project: SerializedProject) => void;
  onMore: (project: SerializedProject) => void;
}) {
  const T = useTheme();
  const isPrivate = project.visibility !== "ORGANIZATION";
  const summary = tasksDoneLabel(projectStats(project));
  return (
    <ListRow
      leading={<ProjectTile icon={project.icon} color={shade} />}
      title={project.name}
      titleAccessory={isPrivate ? <Lock size={14} color={T.textDim} /> : undefined}
      subtitle={summary}
      onPress={() => onPress(project)}
      onLongPress={() => onMore(project)}
      onMore={() => onMore(project)}
      accessibilityLabel={[project.name, isPrivate ? "private" : null, summary]
        .filter(Boolean)
        .join(", ")}
    />
  );
});

export function ProjectsListScreen() {
  const [sheetProject, setSheetProject] = useState<SerializedProject | null>(null);
  const [scope, setScope] = useState<ProjectScope>("all");

  const { user } = useAuth();
  const projectsQuery = useProjectsList();
  useReadOnReturn(projectsQuery);
  const refresh = usePullRefresh(projectsQuery.refetch);
  const shades = useProjectShades();
  const deleteProject = useDeleteProject();
  const toggleBookmark = useToggleBookmark();
  const sheetIsBookmarked = useIsBookmarked(sheetProject?.urn ?? "").data ?? false;
  const allProjects = useMemo(() => projectsQuery.data ?? [], [projectsQuery.data]);
  const currentUserId = user?.id ?? "";

  const projects = useMemo(() => {
    if (scope === "all") return allProjects;
    return allProjects.filter(
      (p) =>
        bucketForContent({
          ownerId: p.ownerId,
          accessMode: p.accessMode,
          currentUserId,
        }) === scope,
    );
  }, [allProjects, scope, currentUserId]);

  const openProject = useCallback((project: SerializedProject) => {
    router.push(`/projects/${project.id}`);
  }, []);

  // Seeds a new note that opens with the project already @-mentioned, so the
  // note and the project reference each other from the first save.
  const openProjectNote = useCallback((project: SerializedProject) => {
    router.push({
      pathname: "/notes/edit",
      params: {
        initialTitle: `${project.name} notes`,
        initialContent: `[[[${sanitizeMentionLabel(project.name)}|${project.urn}]]]\n\n`,
      },
    });
  }, []);

  const renderProject = useCallback(
    ({ item }: { item: SerializedProject }) => (
      <ProjectRow
        project={item}
        shade={shades[item.id]}
        onPress={openProject}
        onMore={setSheetProject}
      />
    ),
    [openProject, shades],
  );

  return (
    <Screen
      header={
        <ScreenHeader
          variant="root"
          title="Projects"
          actions={[
            { key: "new", label: "New project", icon: HEADER_ICONS.add, onPress: newProject },
          ]}
          menu={[
            {
              items: [
                {
                  key: "my-time",
                  label: "My time",
                  icon: HEADER_ICONS.time,
                  onPress: () => router.push("/projects/time"),
                },
                {
                  key: "portfolio",
                  label: "Portfolio",
                  icon: HEADER_ICONS.portfolio,
                  onPress: () => router.push("/projects/portfolio"),
                },
              ],
            },
          ]}
        />
      }
    >
      <ScreenList
        data={projects}
        keyExtractor={(project) => project.id}
        renderItem={renderProject}
        controlRow={
          <ControlRow>
            <ChipRow
              items={SCOPES}
              value={scope}
              onChange={setScope}
              accessibilityLabel="Which projects to show"
            />
          </ControlRow>
        }
        state={readState(projectsQuery)}
        onRetry={projectsQuery.refetch}
        loading={<LoadingState leading="tile" />}
        refresh={refresh}
        empty={
          scope === "all" || allProjects.length === 0 ? (
            <EmptyState
              icon={Kanban}
              title="No projects yet"
              text="Create the first one to plan and track work."
              action={{ label: "New project", onPress: newProject }}
            />
          ) : (
            <EmptyState
              icon={Kanban}
              {...EMPTY_SCOPE[scope]}
              secondaryAction={{ label: "Show all", onPress: () => setScope("all") }}
            />
          )
        }
      />

      <ActionSheet
        visible={!!sheetProject}
        onClose={() => setSheetProject(null)}
        title={sheetProject?.name ?? ""}
        subtitle={sheetProject ? projectSheetSubtitle(sheetProject) : ""}
        leading={
          sheetProject ? (
            <ProjectTile icon={sheetProject.icon} color={shades[sheetProject.id]} />
          ) : undefined
        }
        actions={[
          {
            icon: HEADER_ICONS.add,
            label: "New task",
            onPress: () => {
              const pid = sheetProject?.id;
              setSheetProject(null);
              if (pid) {
                router.push({ pathname: "/projects/task/create", params: { projectId: pid } });
              }
            },
          },
          {
            ...bookmarkItem(sheetIsBookmarked, () => {
              if (sheetProject) toggleBookmark.mutate(sheetProject.urn);
            }),
            keepOpen: true,
          },
          { ...referenceLinkItem(sheetProject?.urn ?? ""), keepOpen: true },
          {
            icon: HEADER_ICONS.compose,
            label: "New project note",
            onPress: () => {
              const target = sheetProject;
              setSheetProject(null);
              if (target) openProjectNote(target);
            },
          },
          {
            icon: HEADER_ICONS.trash,
            label: "Delete",
            isDanger: true,
            onPress: () => {
              const target = sheetProject;
              setSheetProject(null);
              if (!target) return;
              confirmDestructive({
                title: "Delete project",
                message: `"${target.name}" and its ${target.taskCount} task${target.taskCount === 1 ? "" : "s"} will move to trash.`,
                onConfirm: () => deleteProject.mutate(target.id),
              });
            },
          },
        ]}
      />
    </Screen>
  );
}
