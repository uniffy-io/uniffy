import React, { useMemo, useState } from "react";
import { StyleSheet, View } from "react-native";
import { Warning } from "phosphor-react-native";
import { router, useLocalSearchParams, useNavigation } from "expo-router";
import { ContentType } from "@uniffy/proto/common/v1/common_pb";
import { FieldType } from "@uniffy/proto/projects/v1/projects_pb";
import { AccessLost } from "@shared/components/AccessLost";
import { AppText } from "@shared/components/AppText";
import { Chip } from "@shared/components/Chip";
import { PartRow } from "@shared/components/PartState";
import { HEADER_ICONS } from "@shared/components/headerIcons";
import { ListGroup } from "@shared/components/ListGroup";
import { ListRow } from "@shared/components/ListRow";
import { MoreFieldsRow } from "@shared/components/MoreFieldsRow";
import { PageTitle } from "@shared/components/PageTitle";
import { Screen } from "@shared/components/Screen";
import { ScreenHeader } from "@shared/components/ScreenHeader";
import { ScreenScroll } from "@shared/components/ScreenScroll";
import { SectionHeader } from "@shared/components/SectionHeader";
import { StatusPill } from "@shared/components/StatusPill";
import { Touch } from "@shared/components/Touch";
import { useCommentsAction } from "@shared/comments/useCommentsAction";
import { DescriptionSection } from "@shared/editor/DescriptionSection";
import { useLostAccess } from "@shared/hooks/useLostAccess";
import { useScreenFocused } from "@shared/hooks/useScreenFocused";
import { roleCanEdit } from "@shared/permissions/contentRoles";
import { useLiveReading } from "@shared/realtime/useLiveReading";
import { NotOpened } from "@shared/components/ErrorState";
import { SubjectAvatarStack } from "@shared/directory/SubjectAvatarStack";
import { SubjectPickerSheet } from "@shared/directory/SubjectPickerSheet";
import { useDirectory } from "@shared/directory/useDirectory";
import { confirmDestructive } from "@shared/lib/confirmDestructive";
import { formatRelativeTime } from "@shared/lib/dateFormatting";
import { useTheme } from "@shared/hooks/useTheme";
import { readState } from "@shared/lib/failedRead";
import { toggled } from "@shared/lib/toggled";
import { tellIfOffline } from "@shared/lib/alertFailure";
import { useAuth } from "@core/providers/AuthContext";
import { GUTTER, SPACE } from "@theme/tokens";
import { TagPickerSheet } from "@features/tags/components/TagPickerSheet";
import { DateRow } from "@features/calendar/components/DateRow";
import { OptionPickerSheet } from "@features/projects/components/OptionPickerSheet";
import { PriorityGlyph } from "@features/projects/components/PriorityGlyph";
import { RecurrenceSheet } from "@features/projects/components/RecurrenceSheet";
import { SprintPickerSheet } from "@features/projects/components/SprintPickerSheet";
import { StatusGlyph } from "@features/projects/components/StatusGlyph";
import { TaskActivity } from "@features/projects/components/TaskActivity";
import { TaskPickerSheet } from "@features/projects/components/TaskPickerSheet";
import { TaskTypePickerSheet } from "@features/projects/components/TaskTypePickerSheet";
import { TaskWorklogSection } from "@features/projects/components/TaskWorklogSection";
import { TimeInputSheet } from "@features/projects/components/TimeInputSheet";
import { useAssigneePinnedRows } from "@features/projects/useAssigneePinnedRows";
import {
  useDeleteTask,
  useToggleTaskWatcher,
  useUpdateTask,
} from "@features/projects/useProjectMutations";
import {
  useProject,
  useProjectSprints,
  useProjectTasks,
  useTask,
  useTaskWatchers,
} from "@features/projects/useProjects";
import {
  getOptionById,
  getPriorityOptions,
  getStatusOptions,
} from "@features/projects/projectsSerializer";
import type { PlainSelectOption, SerializedTask } from "@features/projects/projectsSerializer";
import { statusIdForSemantic } from "@features/projects/statusSemantics";
import { formatTaskDate } from "@features/projects/taskDates";
import { describeRecurrence, parseRecurrence } from "@features/projects/taskRecurrence";
import { isTaskBlocked } from "@features/projects/taskRelations";
import { getHierarchyRuleViolation, getTaskTypeConfig } from "@features/projects/taskTypes";
import { formatMinutes } from "@features/projects/timeFormatting";
import { useTimerAction } from "@features/projects/useTimerAction";

type DetailSheet =
  | "status"
  | "priority"
  | "assignees"
  | "type"
  | "sprint"
  | "parent"
  | "estimate"
  | "tags"
  | "blockers"
  | "repeat";

/** Every task under `rootId`, plus `rootId` itself. */
function collectDescendantIds(tasks: SerializedTask[], rootId: string): string[] {
  const childrenOf = new Map<string, string[]>();
  for (const task of tasks) {
    if (!task.parentId) continue;
    const siblings = childrenOf.get(task.parentId);
    if (siblings) siblings.push(task.id);
    else childrenOf.set(task.parentId, [task.id]);
  }

  const ids = [rootId];
  const seen = new Set(ids);
  for (let i = 0; i < ids.length; i++) {
    for (const childId of childrenOf.get(ids[i]) ?? []) {
      if (seen.has(childId)) continue;
      seen.add(childId);
      ids.push(childId);
    }
  }
  return ids;
}

export function TaskDetailScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const navigation = useNavigation();
  const T = useTheme();

  const taskQuery = useTask(id);
  const task = taskQuery.data;
  const projectQuery = useProject(task?.projectId);
  const project = projectQuery.data;
  const projectTasks = useProjectTasks(task?.projectId);
  const allTasks = projectTasks.tasks;
  const sprintsQuery = useProjectSprints(task?.projectId);
  const sprints = sprintsQuery.data ?? [];
  const { user, organizationId } = useAuth();
  const currentUserId = user?.id;
  const watchersQuery = useTaskWatchers(id);
  const updateTask = useUpdateTask();
  const deleteTask = useDeleteTask();
  const toggleWatcher = useToggleTaskWatcher();
  const [sheet, setSheet] = useState<DetailSheet | null>(null);
  const [showAll, setShowAll] = useState(false);

  // No share action: a task's access is its project's, shared from the project.
  const comments = useCommentsAction(ContentType.TASK, task?.id);
  const timer = useTimerAction(id, task?.projectId);
  const { byId: people } = useDirectory(task?.assigneeIds ?? []);

  // Re-parenting onto a descendant would create a cycle, so the whole subtree
  // is off-limits as a parent - not just the task itself.
  const taskId = task?.id;
  const descendantIds = useMemo(
    () => (taskId ? collectDescendantIds(allTasks, taskId) : []),
    [allTasks, taskId],
  );
  // A task already waiting on this one would close a loop the server refuses.
  const blockerExcludeIds = useMemo(
    () =>
      taskId
        ? [taskId, ...allTasks.filter((t) => t.blockedByTaskIds.includes(taskId)).map((t) => t.id)]
        : [],
    [allTasks, taskId],
  );

  type TaskPatch = Omit<Parameters<typeof updateTask.mutate>[0], "taskId" | "projectId">;
  const patch = (changes: TaskPatch) => {
    if (task) updateTask.mutate({ taskId: task.id, projectId: task.projectId, ...changes });
  };
  const toggleAssignee = (userId: string) =>
    patch({ assigneeIds: toggled(task?.assigneeIds ?? [], userId) });

  const assigneePinned = useAssigneePinnedRows({
    selectedIds: task?.assigneeIds ?? [],
    onAssignToMe: toggleAssignee,
    onUnassign: () => {
      if (task && task.assigneeIds.length > 0) patch({ assigneeIds: [] });
    },
  });

  const canEdit = roleCanEdit(project?.userRole);
  // The editor lies over this page and attaches the same document, which has one holder at a time.
  const isFocused = useScreenFocused();
  const reading = useLiveReading({
    contentType: "TASK",
    contentId: taskId,
    organizationId,
    answer: task?.description ?? "",
    readAt: taskQuery.dataUpdatedAt,
    allowedAt: projectQuery.dataUpdatedAt,
    enabled: isFocused && !!task && !!project,
    canEdit,
  });

  const isLost = useLostAccess(reading.status, [taskQuery, projectQuery], deleteTask);
  if (isLost) return <AccessLost page="Task" />;

  // The names of status and priority are in the project, so a task without it is half a page.
  if (!task || !project) {
    const missing = task ? projectQuery : taskQuery;
    return (
      <Screen header={<ScreenHeader title="Task" titleOnScroll />}>
        <ScreenScroll
          state={readState(missing)}
          error={
            <NotOpened
              what="task"
              error={missing.error}
              retrying={missing.isFetching}
              onRetry={() => void missing.refetch()}
            />
          }
        />
      </Screen>
    );
  }

  const watcherIds = watchersQuery.data?.watcherIds ?? [];
  const watchers = watchersQuery.data?.count ?? 0;
  const isWatching = !!currentUserId && watcherIds.includes(currentUserId);

  const statusOptions = getStatusOptions(project);
  const priorityOptions = getPriorityOptions(project);
  const status = getOptionById(statusOptions, task.status);
  const priority = getOptionById(priorityOptions, task.priority);
  const statusName = status?.label ?? "No status";
  const priorityName = priority?.label ?? "No priority";

  const subtasks = allTasks.filter((t) => t.parentId === task.id);
  const subtasksDone = subtasks.filter((t) => t.completedAt).length;
  const tasksById = new Map(allTasks.map((t) => [t.id, t]));
  const blockers = task.blockedByTaskIds.flatMap((blockId) => tasksById.get(blockId) ?? []);

  const typeConfig = getTaskTypeConfig(task.taskType);
  const sprint = sprints.find((s) => s.id === task.sprintId);
  const parent = allTasks.find((t) => t.id === task.parentId);
  const recurrence = parseRecurrence(task.recurrenceRule);
  const hierarchyWarning = getHierarchyRuleViolation(task.taskType, parent?.taskType ?? null);

  const toggleSubtask = (subtask: SerializedTask) => {
    // Resolved by semantic, not by list position: a project can add a status after its
    // completed one or reorder one in front of its to-do one.
    const next = statusIdForSemantic(statusOptions, subtask.completedAt ? "todo" : "completed");
    if (!next) return;
    updateTask.mutate({ taskId: subtask.id, projectId: task.projectId, status: next });
  };

  const tasksRead = {
    data: projectTasks.complete || undefined,
    isPending: !projectTasks.failed,
    isEnabled: true,
    refetch: projectTasks.retry,
  };
  // Fields without a value wait behind one row, so the page starts with what is known. A field has
  // an `unread` value while the read that names it has no answer.
  const optionalFields = [
    {
      sheet: "sprint" as const,
      title: "Sprint",
      value: sprint?.name,
      unread: task.sprintId && !sprintsQuery.data ? sprintsQuery : undefined,
      none: "Backlog",
    },
    {
      sheet: "parent" as const,
      title: "Parent",
      value: parent?.title,
      unread: task.parentId && !projectTasks.complete ? tasksRead : undefined,
      none: "Add",
    },
    {
      sheet: "repeat" as const,
      title: "Repeat",
      value: recurrence ? describeRecurrence(recurrence) : undefined,
      none: "Never",
    },
    {
      sheet: "estimate" as const,
      title: "Estimate",
      value: task.estimatedMinutes ? formatMinutes(task.estimatedMinutes) : undefined,
      none: "Add",
    },
    {
      sheet: "tags" as const,
      title: "Tags",
      // They have a section of their own once there are some.
      value: task.tags.length > 0 ? null : undefined,
      none: "Add",
    },
    {
      sheet: "blockers" as const,
      title: "Blocked by",
      value: blockers.length > 0 ? null : undefined,
      unread: task.blockedByTaskIds.length > 0 && !projectTasks.complete ? tasksRead : undefined,
      none: "Nothing",
    },
  ].filter((field) => field.value !== null);
  const shownFields = optionalFields.filter((field) => showAll || field.value || field.unread);
  const hasHidden = optionalFields.some((field) => !field.value && !field.unread);

  const confirmDelete = () =>
    confirmDestructive({
      title: "Delete task",
      message: `"${task.title}" will move to trash.`,
      onConfirm: () =>
        deleteTask.mutate(
          { taskId: task.id, projectId: task.projectId },
          { onSuccess: () => navigation.goBack() },
        ),
    });

  return (
    <Screen
      header={
        <ScreenHeader
          title={task.title}
          titleOnScroll
          actions={[timer.action, comments.action]}
          menu={[
            {
              items: [
                {
                  key: "edit",
                  label: "Edit",
                  icon: HEADER_ICONS.edit,
                  onPress: () =>
                    router.push({
                      pathname: "/projects/task/create",
                      params: { taskId: task.id },
                    }),
                },
                {
                  key: "watch",
                  label: isWatching ? "Stop watching" : "Watch",
                  subtitle:
                    watchers > 0
                      ? `${watchers} ${watchers === 1 ? "person watches" : "people watch"}`
                      : undefined,
                  icon: HEADER_ICONS.watch,
                  onPress: () => toggleWatcher.mutate(task.id),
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
          ]}
        />
      }
    >
      <ScreenScroll
        gap={0}
        // What another person writes above the reader does not move the page.
        maintainVisibleContentPosition={{ minIndexForVisible: 0 }}
      >
        <View style={styles.sections}>
          <AppText variant="subhead" tone="secondary" numberOfLines={1} style={styles.origin}>
            {`${project.slug}-${task.number} in ${project.name}`}
          </AppText>
          <PageTitle>{task.title}</PageTitle>
          <View style={styles.pills}>
            <Chip
              label={statusName}
              leading={<StatusGlyph status={status} size={18} />}
              caret
              onPress={() => setSheet("status")}
              accessibilityLabel={`Status, ${statusName}`}
            />
            <Chip
              label={priorityName}
              leading={<PriorityGlyph priority={priority} size={16} />}
              caret
              onPress={() => setSheet("priority")}
              accessibilityLabel={`Priority, ${priorityName}`}
            />
            {isTaskBlocked(task, tasksById) ? (
              <StatusPill label="Blocked" tone="warning" style={styles.blocked} />
            ) : null}
          </View>

          {timer.clock}
        </View>

        <DescriptionSection
          reading={reading}
          place="projects"
          onEdit={
            canEdit
              ? () =>
                  router.push({
                    pathname: "/projects/task/description",
                    params: { taskId: task.id },
                  })
              : undefined
          }
        >
          <View style={[styles.sections, styles.tail]}>
            <ListGroup title="Details">
              <ListRow
                chevron
                title="Assignees"
                value={
                  task.assigneeIds.length === 0
                    ? "Add"
                    : task.assigneeIds.length === 1
                      ? people.get(task.assigneeIds[0])?.name
                      : undefined
                }
                trailing={<SubjectAvatarStack subjectIds={task.assigneeIds} size={24} />}
                onPress={() => setSheet("assignees")}
              />
              <ListRow
                chevron
                title="Type"
                value={typeConfig.label}
                onPress={() => setSheet("type")}
              />
              {shownFields.map((field) =>
                field.unread ? (
                  <PartRow key={field.sheet} title={field.title} query={field.unread} quiet />
                ) : (
                  <ListRow
                    chevron
                    key={field.sheet}
                    title={field.title}
                    value={field.value ?? field.none}
                    onPress={() => setSheet(field.sheet)}
                  />
                ),
              )}
              {showAll ? (
                <ListRow title="Created" value={formatRelativeTime(task.createdAt)} />
              ) : null}
              {hasHidden || !showAll ? (
                <MoreFieldsRow open={showAll} onToggle={() => setShowAll((prev) => !prev)} />
              ) : null}
            </ListGroup>

            {hierarchyWarning ? (
              <View style={styles.warning}>
                <Warning size={18} color={T.orange} />
                <AppText variant="footnote" style={[styles.warningText, { color: T.orange }]}>
                  {hierarchyWarning}
                </AppText>
              </View>
            ) : null}

            <ListGroup title="Dates">
              <DateRow
                title="Start date"
                value={task.startDate}
                onChange={(startDate) => patch({ startDate })}
              />
              <DateRow
                title="Due date"
                value={task.dueDate}
                onChange={(dueDate) => patch({ dueDate })}
              />
            </ListGroup>

            {task.tags.length > 0 ? (
              <View>
                <SectionHeader
                  title="Tags"
                  action={{ label: "Edit", onPress: () => setSheet("tags") }}
                />
                <View style={styles.tags}>
                  {task.tags.map((tag) => (
                    <StatusPill key={tag.id} label={tag.name} color={tag.color} />
                  ))}
                </View>
              </View>
            ) : null}

            {subtasks.length > 0 ? (
              <LinkedTasks
                title={`Subtasks, ${subtasksDone} of ${subtasks.length} done`}
                tasks={subtasks}
                statusOptions={statusOptions}
                projectSlug={project.slug}
                onToggle={toggleSubtask}
              />
            ) : null}

            {blockers.length > 0 ? (
              <LinkedTasks
                title="Blocked by"
                count={blockers.length}
                tasks={blockers}
                statusOptions={statusOptions}
                projectSlug={project.slug}
                onEdit={() => setSheet("blockers")}
              />
            ) : null}

            <TaskWorklogSection
              taskId={task.id}
              taskTitle={task.title}
              spentMinutes={task.timeSpentMinutes}
              estimatedMinutes={task.estimatedMinutes}
            />

            <TaskActivity
              taskId={task.id}
              // Activity rows store raw ids - option ids for status/priority changes, user
              // ids for assignment changes. Show whichever label we can resolve.
              lookups={{
                optionLabel: (fieldId, optionId) =>
                  project.fieldDefinitions
                    .find((f) => f.id === fieldId)
                    ?.options.find((o) => o.id === optionId)?.label,
                fieldName: (fieldId) =>
                  project.fieldDefinitions.find((f) => f.id === fieldId)?.name,
                isMultiSelect: (fieldId) =>
                  project.fieldDefinitions.find((f) => f.id === fieldId)?.type ===
                  FieldType.MULTI_SELECT,
                taskLabel: (linkedId) => {
                  const linked = tasksById.get(linkedId);
                  return linked && `${project.slug}-${linked.number} ${linked.title}`;
                },
                sprintName: (sprintId) => sprints.find((s) => s.id === sprintId)?.name,
                typeLabel: (taskType) => getTaskTypeConfig(taskType).label,
                date: formatTaskDate,
                minutes: formatMinutes,
              }}
            />
          </View>
        </DescriptionSection>
      </ScreenScroll>

      <OptionPickerSheet
        visible={sheet === "status"}
        onClose={() => setSheet(null)}
        title="Status"
        kind="status"
        options={statusOptions}
        selectedId={task.status}
        onSelect={(next) => patch({ status: next })}
      />
      <OptionPickerSheet
        visible={sheet === "priority"}
        onClose={() => setSheet(null)}
        title="Priority"
        kind="priority"
        options={priorityOptions}
        selectedId={task.priority}
        allowNone
        onSelect={(next) => patch({ priority: next })}
      />
      <SubjectPickerSheet
        visible={sheet === "assignees"}
        onClose={() => setSheet(null)}
        title="Assignees"
        selectedIds={task.assigneeIds}
        onToggle={toggleAssignee}
        busy={updateTask.isPending}
        pinned={assigneePinned}
      />
      <TaskTypePickerSheet
        visible={sheet === "type"}
        onClose={() => setSheet(null)}
        selectedType={task.taskType}
        onSelect={(taskType) => patch({ taskType })}
      />
      <RecurrenceSheet
        visible={sheet === "repeat"}
        onClose={() => setSheet(null)}
        rule={task.recurrenceRule}
        onSave={(recurrenceRule) => patch({ recurrenceRule })}
      />
      <SprintPickerSheet
        visible={sheet === "sprint"}
        onClose={() => setSheet(null)}
        sprints={sprints}
        selectedId={task.sprintId}
        onSelect={(sprintId) => patch({ sprintId })}
      />
      <TaskPickerSheet
        visible={sheet === "parent"}
        onClose={() => setSheet(null)}
        title="Parent task"
        projectSlug={project.slug}
        project={projectTasks}
        excludeIds={descendantIds}
        selectedIds={task.parentId ? [task.parentId] : []}
        statusOptions={statusOptions}
        allowNone
        onToggle={(parentId) => patch({ parentId })}
      />
      <TaskPickerSheet
        visible={sheet === "blockers"}
        onClose={() => setSheet(null)}
        title="Blocked by"
        projectSlug={project.slug}
        project={projectTasks}
        excludeIds={blockerExcludeIds}
        selectedIds={task.blockedByTaskIds}
        statusOptions={statusOptions}
        rankAgainst={task}
        multi
        onToggle={(blockerId) => {
          if (blockerId) patch({ blockedByTaskIds: toggled(task.blockedByTaskIds, blockerId) });
        }}
      />
      <TimeInputSheet
        visible={sheet === "estimate"}
        onClose={() => setSheet(null)}
        title="Estimated time"
        minutes={task.estimatedMinutes}
        onSave={(estimatedMinutes) => {
          if (tellIfOffline("Could not save")) return;
          patch({ estimatedMinutes });
          setSheet(null);
        }}
      />
      <TagPickerSheet
        visible={sheet === "tags"}
        onClose={() => setSheet(null)}
        selectedIds={task.tags.map((tag) => tag.id)}
        busy={updateTask.isPending}
        onToggle={(tagId) =>
          patch({
            tagIds: toggled(
              task.tags.map((tag) => tag.id),
              tagId,
            ),
          })
        }
      />
      {comments.sheet}
    </Screen>
  );
}

function LinkedTasks({
  title,
  count,
  tasks,
  statusOptions,
  projectSlug,
  onEdit,
  onToggle,
}: {
  title: string;
  count?: number;
  tasks: SerializedTask[];
  statusOptions: PlainSelectOption[];
  projectSlug: string | undefined;
  onEdit?: () => void;
  /** Turns the glyph into a button that marks the task as done and back. */
  onToggle?: (task: SerializedTask) => void;
}) {
  return (
    <ListGroup
      title={title}
      count={count}
      action={onEdit ? { label: "Edit", onPress: onEdit } : undefined}
    >
      {tasks.map((task) => {
        const status = getOptionById(statusOptions, task.status);
        const glyph = <StatusGlyph status={status} />;
        return (
          <ListRow
            key={task.id}
            leading={
              onToggle ? (
                <Touch
                  borderless
                  hitSlop={SPACE.md}
                  onPress={() => onToggle(task)}
                  accessibilityRole="checkbox"
                  accessibilityState={{ checked: !!task.completedAt }}
                  accessibilityLabel={`${task.title} is done`}
                >
                  {glyph}
                </Touch>
              ) : (
                glyph
              )
            }
            title={task.title}
            titleLines={2}
            muted={!!task.completedAt}
            subtitle={projectSlug ? `${projectSlug}-${task.number}` : undefined}
            accessibilityLabel={[task.title, status?.label].filter(Boolean).join(", ")}
            onPress={() => router.push(`/projects/task/${task.id}`)}
          />
        );
      })}
    </ListGroup>
  );
}

const styles = StyleSheet.create({
  sections: { gap: SPACE.xxl },
  tail: { marginTop: SPACE.xxl },
  // Pulled together, since these three lines name the task as one block.
  origin: { paddingHorizontal: GUTTER, marginBottom: -SPACE.xl },
  pills: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: SPACE.sm,
    paddingHorizontal: GUTTER,
    marginTop: -SPACE.md,
  },
  blocked: { alignSelf: "center" },
  tags: { flexDirection: "row", flexWrap: "wrap", gap: SPACE.sm, paddingHorizontal: GUTTER },
  warning: {
    flexDirection: "row",
    gap: SPACE.sm,
    paddingHorizontal: GUTTER,
    marginTop: -SPACE.md,
  },
  warningText: { flex: 1 },
});
