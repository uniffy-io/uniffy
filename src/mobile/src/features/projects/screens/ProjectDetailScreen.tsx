import React, { useCallback, useState } from "react";
import { BackHandler, StyleSheet, View } from "react-native";
import { Stack, router, useFocusEffect, useLocalSearchParams, useNavigation } from "expo-router";
import { ContentType } from "@uniffy/proto/common/v1/common_pb";
import { BehindActionBar } from "@shared/components/ActionBar";
import { HEADER_ICONS } from "@shared/components/headerIcons";
import { LoadingState } from "@shared/components/LoadingState";
import { Screen } from "@shared/components/Screen";
import { ScreenHeader } from "@shared/components/ScreenHeader";
import type { HeaderMenuSection } from "@shared/components/screenHeaderTypes";
import { ScreenList } from "@shared/components/ScreenList";
import { useCommentsAction } from "@shared/comments/useCommentsAction";
import { AccessLost } from "@shared/components/AccessLost";
import { NotOpened } from "@shared/components/ErrorState";
import { selectAllAction } from "@shared/components/menuItems";
import { NoMatches } from "@shared/components/NoMatches";
import { useLostAccess } from "@shared/hooks/useLostAccess";
import { useOffline } from "@shared/hooks/useOffline";
import { useReadOnReturn } from "@shared/hooks/useReadOnReturn";
import { confirmDestructive } from "@shared/lib/confirmDestructive";
import { readState } from "@shared/lib/failedRead";
import { useShareAction } from "@shared/permissions/useShareAction";
import { ListNote } from "@features/projects/components/ListNote";
import { ProjectActionBar, hasActionBar } from "@features/projects/components/ProjectActionBar";
import { ProjectBacklogView } from "@features/projects/components/ProjectBacklogView";
import { ProjectBoardView } from "@features/projects/components/ProjectBoardView";
import { ProjectGraphView } from "@features/projects/components/ProjectGraphView";
import { ProjectResources } from "@features/projects/components/ProjectResources";
import { ProjectRoadmapView } from "@features/projects/components/ProjectRoadmapView";
import { ProjectSheets } from "@features/projects/components/ProjectSheets";
import type { ProjectSheet } from "@features/projects/components/ProjectSheets";
import { ProjectTableView } from "@features/projects/components/ProjectTableView";
import { TaskDragPreview } from "@features/projects/components/TaskDragPreview";
import { ViewTabs } from "@features/projects/components/ViewTabs";
import { useDeleteProject } from "@features/projects/useProjectMutations";
import { matchingLabel, useProjectDetailState } from "@features/projects/useProjectDetailState";
import type { ProjectDetailState } from "@features/projects/useProjectDetailState";
import { useHeaderInset } from "@features/projects/useHeaderInset";
import { tasksDoneLabel } from "@features/projects/projectsSerializer";
import type {
  SerializedProject,
  SerializedViewLayout,
} from "@features/projects/projectsSerializer";

/** Layouts that move in two directions. Their row under the header stays, and so does their start. */
const CANVAS_LAYOUTS: ReadonlySet<SerializedViewLayout> = new Set(["board", "roadmap", "graph"]);

// A canvas is dragged sideways, which iOS 26 would take for the way back on the whole screen. The
// edge of the screen still goes back.
const CANVAS_GESTURE = { fullScreenGestureEnabled: false };
const PAGE_GESTURE = { fullScreenGestureEnabled: undefined };

const OUT_OF_DATE = "Tasks may be out of date";

export function ProjectBoardScreen() {
  const { id, view: linkedViewId } = useLocalSearchParams<{ id: string; view?: string }>();
  const navigation = useNavigation();
  const state = useProjectDetailState(id, linkedViewId);
  const [sheet, setSheet] = useState<ProjectSheet | null>(null);
  const offline = useOffline();
  const comments = useCommentsAction(ContentType.PROJECT, state.project?.id);
  const share = useShareAction(ContentType.PROJECT, state.project);
  const deleteProject = useDeleteProject();
  const { project, projectQuery, layout, selecting, clearSelection } = state;
  useReadOnReturn(projectQuery, "stale");

  useFocusEffect(
    useCallback(() => {
      if (!selecting) return;
      const back = BackHandler.addEventListener("hardwareBackPress", () => {
        clearSelection();
        return true;
      });
      return () => back.remove();
    }, [selecting, clearSelection]),
  );

  const isLost = useLostAccess("idle", [projectQuery], deleteProject);
  if (isLost) return <AccessLost page="Project" />;

  if (!project) {
    return (
      <Screen header={<ScreenHeader title="Project" />}>
        <ScreenList
          data={[]}
          renderItem={null}
          state={readState(projectQuery)}
          error={
            <NotOpened
              what="project"
              error={projectQuery.error}
              retrying={projectQuery.isFetching}
              onRetry={() => void projectQuery.refetch()}
            />
          }
        />
      </Screen>
    );
  }

  const canvas = CANVAS_LAYOUTS.has(layout);

  const confirmDelete = () =>
    confirmDestructive({
      title: "Delete project",
      message: `"${project.name}" and its ${state.stats.total} task${state.stats.total === 1 ? "" : "s"} will move to trash.`,
      onConfirm: () => deleteProject.mutate(id, { onSuccess: () => navigation.goBack() }),
    });

  return (
    <Screen
      header={
        <ScreenHeader
          title={project.name}
          subtitle={subtitleOf(state, canvas, offline)}
          search={
            layout === "resources" || selecting
              ? undefined
              : {
                  mode: "button",
                  placeholder: "Search tasks",
                  value: state.query,
                  onChangeText: state.setQuery,
                }
          }
          actions={
            selecting
              ? [selectAllAction(state.allSelected, state.toggleAll)]
              : [
                  {
                    key: "new-task",
                    label: "New task",
                    icon: HEADER_ICONS.add,
                    onPress: () => state.addTask(),
                  },
                ]
          }
          menu={
            selecting
              ? undefined
              : [
                  ...viewMenu(state, setSheet),
                  { items: [comments.menuItem, share.menuItem] },
                  {
                    items: [
                      {
                        key: "edit",
                        label: "Edit",
                        icon: HEADER_ICONS.edit,
                        onPress: () =>
                          router.push({ pathname: "/projects/create", params: { projectId: id } }),
                      },
                      {
                        key: "resources",
                        label: "Resources",
                        icon: HEADER_ICONS.resources,
                        onPress: () =>
                          router.push({
                            pathname: "/projects/resources",
                            params: { projectId: id },
                          }),
                      },
                      {
                        key: "settings",
                        label: "Settings",
                        icon: HEADER_ICONS.settings,
                        onPress: () =>
                          router.push({ pathname: "/projects/settings", params: { id } }),
                      },
                    ],
                  },
                  {
                    items: [
                      {
                        key: "delete",
                        label: "Delete",
                        icon: HEADER_ICONS.trash,
                        destructive: true,
                        onPress: confirmDelete,
                      },
                    ],
                  },
                ]
          }
        />
      }
    >
      <Stack.Screen options={canvas ? CANVAS_GESTURE : PAGE_GESTURE} />
      <BehindActionBar shown={hasActionBar(state)} replacesBar={selecting}>
        <OpenView
          project={project}
          state={state}
          canvas={canvas}
          onFilter={() => setSheet({ kind: "filter" })}
        />
      </BehindActionBar>
      <ProjectActionBar state={state} onSaveAs={() => setSheet({ kind: "saveAs" })} />
      <ProjectSheets state={state} sheet={sheet} onClose={() => setSheet(null)} />
      {comments.sheet}
      {share.sheet}
    </Screen>
  );
}

/** A canvas has no first line for messages, so they take the place of the progress. */
function subtitleOf(
  state: ProjectDetailState,
  canvas: boolean,
  offline: boolean,
): string | undefined {
  if (!state.complete) return state.failed || offline ? undefined : "Loading tasks";
  if (canvas && state.failed) return OUT_OF_DATE;
  if (canvas && state.narrowed) return matchingLabel(state.visibleTasks);
  return tasksDoneLabel(state.stats);
}

function viewMenu(
  state: ProjectDetailState,
  openSheet: (sheet: ProjectSheet) => void,
): HeaderMenuSection[] {
  const { views, layout } = state;
  const active = views.active;
  const sections: HeaderMenuSection[] = [];

  if (state.complete && state.failed) {
    sections.push({
      items: [
        {
          key: "reload",
          label: "Load tasks again",
          icon: HEADER_ICONS.reload,
          onPress: state.retry,
        },
      ],
    });
  }

  const display = [];
  if (layout !== "resources") {
    display.push({
      key: "display",
      label: layout === "table" ? "Group and sort" : "Sort",
      icon: HEADER_ICONS.sort,
      onPress: () => openSheet({ kind: "display" }),
    });
  }
  if (state.canEdit && state.inColumnView) {
    display.push({
      key: "select",
      label: "Select",
      icon: HEADER_ICONS.select,
      onPress: state.startSelecting,
    });
  }
  if (display.length > 0) sections.push({ items: display });

  if (active && views.ownsView(active)) {
    sections.push({
      title: active.name,
      items: [
        {
          key: "rename-view",
          label: "Rename view",
          icon: HEADER_ICONS.rename,
          onPress: () => openSheet({ kind: "rename", view: active }),
        },
        {
          key: "delete-view",
          label: "Delete view",
          icon: HEADER_ICONS.trash,
          destructive: true,
          onPress: () =>
            confirmDestructive({
              title: "Delete view",
              message: `"${active.name}" will be deleted. Tasks are not affected.`,
              confirmLabel: "Delete view",
              onConfirm: () => views.remove(active),
            }),
        },
      ],
    });
  }
  return sections;
}

function OpenView({
  project,
  state,
  canvas,
  onFilter,
}: {
  project: SerializedProject;
  state: ProjectDetailState;
  canvas: boolean;
  onFilter: () => void;
}) {
  const headerInset = useHeaderInset();
  const { views, layout, drag, draggedTask } = state;

  const tabs = (
    <ViewTabs
      views={views.views}
      activeId={views.active?.id}
      filterCount={state.filterCount}
      onSelect={state.selectView}
      onFilter={layout === "resources" ? undefined : onFilter}
    />
  );

  if (views.active && layout === "resources") {
    return (
      <ProjectResources
        tasks={state.tasks}
        complete={state.complete}
        failed={state.failed}
        onRetry={state.retry}
        controlRow={tabs}
      />
    );
  }

  if (!views.active || !state.complete) {
    return (
      <ScreenList
        data={[]}
        renderItem={null}
        controlRow={tabs}
        state={state.failed ? "error" : "loading"}
        onRetry={state.retry}
        loading={<LoadingState leading="none" />}
      />
    );
  }

  const shared = {
    relations: state.relations,
    projectSlug: project.slug,
    statusOptions: state.statusOptions,
    priorityOptions: state.priorityOptions,
  };
  const dragOverlay = draggedTask ? (
    <TaskDragPreview
      task={draggedTask}
      taskKey={`${project.slug}-${draggedTask.number}`}
      priorityOptions={state.priorityOptions}
      style={drag.previewStyle}
    />
  ) : null;

  const noMatches = state.query.trim()
    ? "Try other words or fewer filters."
    : "Nothing fits these filters. Turn one off to see more.";

  if (canvas) {
    return (
      <View style={[styles.canvas, { paddingTop: headerInset }]}>
        {tabs}
        {layout === "board" ? (
          <ProjectBoardView
            {...shared}
            tasksFor={state.groupTasks}
            selecting={state.selecting}
            selectedIds={state.selectedIds}
            drag={drag}
            overlay={dragOverlay}
            onOpen={state.openOrSelect}
            onToggleGroup={state.toggleGroup}
            onAddTask={state.addTask}
          />
        ) : state.narrowed && state.visibleTasks.length === 0 ? (
          <NoMatches text={noMatches} />
        ) : layout === "roadmap" ? (
          <ProjectRoadmapView {...shared} tasks={state.visibleTasks} onOpenTask={state.openTask} />
        ) : (
          <ProjectGraphView
            {...shared}
            project={project}
            tasks={state.visibleTasks}
            onOpenTask={state.openTask}
          />
        )}
      </View>
    );
  }

  // The backlog lists a subtask with its parent only, so the count leaves it out too.
  const matches =
    layout === "backlog" ? state.visibleTasks.filter((task) => !task.parentId) : state.visibleTasks;
  const note = state.failed ? (
    <ListNote
      text={OUT_OF_DATE}
      tone="danger"
      action={{ label: "Try again", onPress: state.retry }}
    />
  ) : state.narrowed && matches.length > 0 ? (
    <ListNote text={matchingLabel(matches)} />
  ) : null;

  if (layout === "backlog") {
    return (
      <ProjectBacklogView
        {...shared}
        controlRow={tabs}
        note={note}
        project={project}
        tasks={state.visibleTasks}
        allTasks={state.tasks}
        narrowed={state.narrowed}
        noMatches={noMatches}
        canEdit={state.canEdit}
        onOpenTask={state.openTask}
      />
    );
  }

  return (
    <ProjectTableView
      {...shared}
      controlRow={tabs}
      note={note}
      groups={state.tableGroups}
      narrowed={state.narrowed}
      noMatches={noMatches}
      outline={state.outline}
      empty={state.visibleTasks.length === 0 && (state.narrowed || state.tasks.length === 0)}
      selecting={state.selecting}
      selectedIds={state.selectedIds}
      collapsed={state.collapsed}
      expanded={state.expanded}
      drag={drag}
      overlay={dragOverlay}
      onOpen={state.openOrSelect}
      onToggleGroup={state.toggleGroup}
      onToggleCollapsed={state.toggleCollapsed}
      onToggleExpand={state.toggleExpanded}
      onAddTask={() => state.addTask()}
    />
  );
}

const styles = StyleSheet.create({ canvas: { flex: 1 } });
