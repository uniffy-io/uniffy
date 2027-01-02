import React, { useState } from "react";
import { router, useLocalSearchParams } from "expo-router";
import { useAuth } from "@core/providers/AuthContext";
import { NotOpened } from "@shared/components/ErrorState";
import { ListGroup } from "@shared/components/ListGroup";
import { ListRow } from "@shared/components/ListRow";
import { MoreFieldsRow } from "@shared/components/MoreFieldsRow";
import { PartRow } from "@shared/components/PartState";
import { Screen } from "@shared/components/Screen";
import { ScreenHeader } from "@shared/components/ScreenHeader";
import { ScreenScroll } from "@shared/components/ScreenScroll";
import { SubjectAvatarStack } from "@shared/directory/SubjectAvatarStack";
import { SubjectPickerSheet } from "@shared/directory/SubjectPickerSheet";
import { useDirectory } from "@shared/directory/useDirectory";
import { EditorField, EditorFieldTools } from "@shared/editor/EditorField";
import { useEditorField } from "@shared/editor/useEditorField";
import { TagPickerSheet } from "@features/tags/components/TagPickerSheet";
import { DateRow } from "@features/calendar/components/DateRow";
import { FormTitleInput } from "@shared/components/FormTitleInput";
import { readState } from "@shared/lib/failedRead";
import { OptionPickerSheet } from "@features/projects/components/OptionPickerSheet";
import { PriorityGlyph } from "@features/projects/components/PriorityGlyph";
import { SprintPickerSheet } from "@features/projects/components/SprintPickerSheet";
import { StatusGlyph } from "@features/projects/components/StatusGlyph";
import { TaskTypePickerSheet } from "@features/projects/components/TaskTypePickerSheet";
import { TimeInputSheet } from "@features/projects/components/TimeInputSheet";
import { useAssigneePinnedRows } from "@features/projects/useAssigneePinnedRows";
import { useCreateTask, useUpdateTask } from "@features/projects/useProjectMutations";
import { useProject, useProjectSprints, useTask } from "@features/projects/useProjects";
import {
  getOptionById,
  getPriorityOptions,
  getStatusOptions,
} from "@features/projects/projectsSerializer";
import { getHierarchyRuleViolation, getTaskTypeConfig } from "@features/projects/taskTypes";
import { formatMinutes } from "@features/projects/timeFormatting";

const DEFAULT_TYPE = "task";

type CreateSheet =
  | "status"
  | "priority"
  | "assignees"
  | "type"
  | "sprint"
  | "estimate"
  | "tags"
  | null;

export function CreateTaskScreen() {
  const {
    projectId: projectIdParam,
    taskId,
    status: initialStatus,
  } = useLocalSearchParams<{ projectId?: string; taskId?: string; status?: string }>();
  const isEditing = !!taskId;
  const { user, organizationId } = useAuth();
  const currentUserId = user?.id;

  const taskQuery = useTask(taskId);
  const task = taskQuery.data;
  const projectId = isEditing ? task?.projectId : projectIdParam;

  const projectQuery = useProject(projectId);
  const project = projectQuery.data;
  const createTask = useCreateTask();
  const updateTask = useUpdateTask();

  const sprintsQuery = useProjectSprints(projectId);
  const sprints = sprintsQuery.data ?? [];
  const parentQuery = useTask(task?.parentId);

  const statusOptions = project ? getStatusOptions(project) : [];
  const priorityOptions = project ? getPriorityOptions(project) : [];

  const [title, setTitle] = useState("");
  const description = useEditorField(organizationId);
  const [selectedStatus, setSelectedStatus] = useState<string>(
    initialStatus ?? statusOptions[0]?.id ?? "",
  );
  const [selectedPriority, setSelectedPriority] = useState<string>("");
  const [startDate, setStartDate] = useState<string | null>(null);
  const [dueDate, setDueDate] = useState<string | null>(null);
  // New work defaults to its creator; editing keeps the task's own list once it loads.
  const [assigneeIds, setAssigneeIds] = useState<string[]>(() =>
    !isEditing && currentUserId ? [currentUserId] : [],
  );
  const [taskType, setTaskType] = useState(DEFAULT_TYPE);
  const [sprintId, setSprintId] = useState<string | null>(null);
  const [tagIds, setTagIds] = useState<string[]>([]);
  const [estimatedMinutes, setEstimatedMinutes] = useState<number | null>(null);
  const [sheet, setSheet] = useState<CreateSheet>(null);
  const [more, setMore] = useState(false);

  // Default the status once the project's options load (create mode only).
  // Guarded so this render-time adjustment settles after one pass.
  if (!isEditing && statusOptions.length > 0 && !selectedStatus) {
    setSelectedStatus(initialStatus ?? statusOptions[0].id);
  }

  const toggleAssignee = (userId: string) =>
    setAssigneeIds((prev) =>
      prev.includes(userId) ? prev.filter((id) => id !== userId) : [...prev, userId],
    );

  const { byId: people } = useDirectory(assigneeIds);

  const assigneePinned = useAssigneePinnedRows({
    selectedIds: assigneeIds,
    onAssignToMe: toggleAssignee,
  });

  // Prefill editable fields once the task to edit loads.
  const [prefilled, setPrefilled] = useState(false);
  if (task && !prefilled) {
    setPrefilled(true);
    setTitle(task.title);
    setSelectedStatus(task.status ?? "");
    setSelectedPriority(task.priority ?? "");
    setStartDate(task.startDate);
    setDueDate(task.dueDate);
    setAssigneeIds(task.assigneeIds);
    setTaskType(task.taskType || DEFAULT_TYPE);
    setSprintId(task.sprintId ?? null);
    setTagIds(task.tags.map((t) => t.id));
    setEstimatedMinutes(task.estimatedMinutes ?? null);
  }

  const isSaving = createTask.isPending || updateTask.isPending;
  // The project is known up front when creating and arrives with the task when
  // editing, and either way the save cannot be scoped without it.
  const canSave = title.trim().length > 0 && !isSaving && !!projectId && (!isEditing || !!taskId);

  const typeConfig = getTaskTypeConfig(taskType);
  const status = getOptionById(statusOptions, selectedStatus);
  const priority = getOptionById(priorityOptions, selectedPriority);
  const selectedSprint = sprints.find((s) => s.id === sprintId);
  const parentType = task?.parentId ? (parentQuery.data?.taskType ?? null) : null;
  const hierarchyWarning = getHierarchyRuleViolation(taskType, parentType);

  function handleSave() {
    if (!canSave || !projectId) return;
    if (isEditing && taskId) {
      updateTask.mutate(
        {
          taskId,
          projectId,
          title: title.trim(),
          status: selectedStatus || undefined,
          priority: selectedPriority || undefined,
          assigneeIds,
          startDate,
          dueDate,
          taskType,
          sprintId,
          tagIds,
          estimatedMinutes,
        },
        { onSuccess: () => router.back() },
      );
    } else {
      createTask.mutate(
        {
          projectId,
          title: title.trim(),
          description: description.editor.getSource().trim() || undefined,
          status: selectedStatus || undefined,
          priority: selectedPriority || undefined,
          assigneeIds,
          startDate: startDate ?? undefined,
          dueDate: dueDate ?? undefined,
          taskType,
          sprintId: sprintId ?? undefined,
          tagIds,
          estimatedMinutes: estimatedMinutes ?? undefined,
        },
        { onSuccess: () => router.back() },
      );
    }
  }

  const screenTitle = isEditing ? "Edit task" : "New task";
  const missing = isEditing && !task ? taskQuery : projectQuery;
  const close = () => setSheet(null);

  return (
    <Screen
      background="grouped"
      header={
        <ScreenHeader
          title={screenTitle}
          subtitle={project?.name}
          primary={{
            label: isEditing ? "Save" : "Create",
            onPress: handleSave,
            disabled: !canSave,
            busy: isSaving,
          }}
        />
      }
    >
      <ScreenScroll
        keyboard
        toolsHeight={description.toolsHeight}
        state={readState(missing)}
        error={
          <NotOpened
            what={missing === taskQuery ? "task" : "project"}
            error={missing.error}
            retrying={missing.isFetching}
            onRetry={() => void missing.refetch()}
          />
        }
      >
        <FormTitleInput
          value={title}
          onChangeText={setTitle}
          placeholder="Task title"
          autoFocus={!isEditing}
          next={isEditing ? undefined : description.editor.input.ref}
        />

        {/* The one of an existing task is a live document with a page of its own. */}
        {isEditing ? null : (
          <ListGroup title="Description">
            <EditorField text={description} placeholder="What has to be done" />
          </ListGroup>
        )}

        <ListGroup footer={hierarchyWarning ?? undefined}>
          {statusOptions.length > 0 ? (
            <ListRow
              chevron
              title="Status"
              value={status?.label ?? "None"}
              trailing={status ? <StatusGlyph status={status} size={20} /> : undefined}
              onPress={() => setSheet("status")}
            />
          ) : null}
          {priorityOptions.length > 0 ? (
            <ListRow
              chevron
              title="Priority"
              value={priority?.label ?? "Add"}
              trailing={priority ? <PriorityGlyph priority={priority} size={18} /> : undefined}
              onPress={() => setSheet("priority")}
            />
          ) : null}
          <ListRow
            chevron
            title="Assignees"
            value={
              assigneeIds.length === 0
                ? "Add"
                : assigneeIds.length === 1
                  ? people.get(assigneeIds[0])?.name
                  : undefined
            }
            trailing={<SubjectAvatarStack subjectIds={assigneeIds} size={24} max={5} />}
            onPress={() => setSheet("assignees")}
          />
          <DateRow title="Due date" value={dueDate} onChange={setDueDate} />
          {more || startDate ? (
            <DateRow title="Start date" value={startDate} onChange={setStartDate} />
          ) : null}
          {more || taskType !== DEFAULT_TYPE ? (
            <ListRow
              chevron
              title="Type"
              value={typeConfig.label}
              onPress={() => setSheet("type")}
            />
          ) : null}
          {!sprintsQuery.data && (more || sprintId) ? (
            <PartRow title="Sprint" query={sprintsQuery} />
          ) : more || sprintId ? (
            <ListRow
              chevron
              title="Sprint"
              value={selectedSprint?.name ?? "Backlog"}
              onPress={() => setSheet("sprint")}
            />
          ) : null}
          {more || tagIds.length > 0 ? (
            <ListRow
              chevron
              title="Tags"
              value={
                tagIds.length > 0 ? `${tagIds.length} tag${tagIds.length === 1 ? "" : "s"}` : "Add"
              }
              onPress={() => setSheet("tags")}
            />
          ) : null}
          {more || estimatedMinutes ? (
            <ListRow
              chevron
              title="Estimate"
              value={estimatedMinutes ? formatMinutes(estimatedMinutes) : "Add"}
              onPress={() => setSheet("estimate")}
            />
          ) : null}
          <MoreFieldsRow open={more} onToggle={() => setMore(!more)} />
        </ListGroup>
      </ScreenScroll>
      {isEditing ? null : <EditorFieldTools text={description} />}

      <OptionPickerSheet
        visible={sheet === "status"}
        onClose={close}
        title="Status"
        kind="status"
        options={statusOptions}
        selectedId={selectedStatus}
        onSelect={setSelectedStatus}
      />
      <OptionPickerSheet
        visible={sheet === "priority"}
        onClose={close}
        title="Priority"
        kind="priority"
        options={priorityOptions}
        selectedId={selectedPriority}
        allowNone
        onSelect={setSelectedPriority}
      />
      <SubjectPickerSheet
        visible={sheet === "assignees"}
        onClose={close}
        title="Assignees"
        selectedIds={assigneeIds}
        onToggle={toggleAssignee}
        pinned={assigneePinned}
      />
      <TaskTypePickerSheet
        visible={sheet === "type"}
        onClose={close}
        selectedType={taskType}
        onSelect={setTaskType}
      />
      <SprintPickerSheet
        visible={sheet === "sprint"}
        onClose={close}
        sprints={sprints}
        selectedId={sprintId ?? undefined}
        onSelect={setSprintId}
      />
      <TimeInputSheet
        visible={sheet === "estimate"}
        onClose={close}
        title="Estimated time"
        minutes={estimatedMinutes ?? undefined}
        onSave={(estimate) => {
          setEstimatedMinutes(estimate);
          close();
        }}
      />
      <TagPickerSheet
        visible={sheet === "tags"}
        onClose={close}
        selectedIds={tagIds}
        onToggle={(tagId) =>
          setTagIds((prev) =>
            prev.includes(tagId) ? prev.filter((id) => id !== tagId) : [...prev, tagId],
          )
        }
      />
    </Screen>
  );
}
