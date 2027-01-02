import React, { useMemo, useState } from "react";
import { StyleSheet, View } from "react-native";
import { ArrowDown, ArrowUp, Lock, Plus, Trash, Warning } from "phosphor-react-native";
import { router, useLocalSearchParams, useNavigation } from "expo-router";
import { StackActions } from "expo-router/react-navigation";
import { ContentType } from "@uniffy/proto/common/v1/common_pb";
import { ActionSheet } from "@shared/components/ActionSheet";
import type { ActionItem } from "@shared/components/ActionSheet";
import { AppText } from "@shared/components/AppText";
import { NotOpened } from "@shared/components/ErrorState";
import { HEADER_ICONS } from "@shared/components/headerIcons";
import { ListGroup } from "@shared/components/ListGroup";
import { ListRow } from "@shared/components/ListRow";
import { Screen } from "@shared/components/Screen";
import { ScreenHeader } from "@shared/components/ScreenHeader";
import { ScreenScroll } from "@shared/components/ScreenScroll";
import { confirmDestructive } from "@shared/lib/confirmDestructive";
import { readState } from "@shared/lib/failedRead";
import { ShareSheet } from "@shared/permissions/ShareSheet";
import { roleCanManage } from "@shared/permissions/contentRoles";
import { useTheme } from "@shared/hooks/useTheme";
import { STATUS_PALETTE } from "@theme/theme";
import { GUTTER, SPACE } from "@theme/tokens";
import { OptionPickerSheet } from "@features/projects/components/OptionPickerSheet";
import { StatusEditorSheet } from "@features/projects/components/StatusEditorSheet";
import { StatusGlyph } from "@features/projects/components/StatusGlyph";
import {
  useDeleteProject,
  useDeleteStatus,
  useUpdateField,
} from "@features/projects/useProjectMutations";
import { useProject, useStatusTaskCounts } from "@features/projects/useProjects";
import type { StatusTaskCount } from "@features/projects/useProjects";
import { STATUS_FIELD_ID, buildFieldConfigJson } from "@features/projects/projectsSerializer";
import type { PlainSelectOption } from "@features/projects/projectsSerializer";
import { isRequiredStatusOption, statusIdForSemantic } from "@features/projects/statusSemantics";

type EditTarget = { mode: "add" } | { mode: "edit"; option: PlainSelectOption } | null;

function newStatusId(): string {
  return `status_${Math.random().toString(36).slice(2, 10)}`;
}

/** Every task in a status, subtasks too, which the progress of the project leaves out. */
function inUseLabel({ count, capped }: StatusTaskCount): string {
  if (count === 1) return "1 task or subtask";
  return `${count}${capped ? "+" : ""} tasks and subtasks`;
}

export function ProjectSettingsScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const navigation = useNavigation();
  const T = useTheme();

  const projectQuery = useProject(id);
  const updateField = useUpdateField();
  const deleteStatus = useDeleteStatus();
  const deleteProject = useDeleteProject();

  const [editTarget, setEditTarget] = useState<EditTarget>(null);
  const [migrateFrom, setMigrateFrom] = useState<PlainSelectOption | null>(null);
  const [menuStatusId, setMenuStatusId] = useState<string | null>(null);
  const [shareOpen, setShareOpen] = useState(false);

  const project = projectQuery.data;
  const statusField = project?.fieldDefinitions.find((f) => f.id === STATUS_FIELD_ID);

  // The editor shows what the server actually stores. `getStatusOptions` would
  // substitute built-in defaults for an empty list, and saving those would
  // write statuses the project never had.
  const statuses = useMemo(
    () => [...(statusField?.options ?? [])].sort((a, b) => a.sortOrder - b.sortOrder),
    [statusField],
  );
  const missingDoneStatus =
    statuses.length > 0 && statusIdForSemantic(statuses, "completed") === null;
  const canManage = project ? roleCanManage(project.userRole) : false;

  const statusIds = useMemo(() => statuses.map((status) => status.id), [statuses]);
  const { data: taskCounts } = useStatusTaskCounts(id, statusIds);
  const migrateCount = migrateFrom ? taskCounts?.get(migrateFrom.id) : undefined;

  // sortOrder is renumbered from the array position on every write, so the list
  // order on screen is always what the board and the pickers will use.
  const persist = (options: PlainSelectOption[]) => {
    if (!statusField || !project) return;
    const renumbered = options.map((option, index) => ({ ...option, sortOrder: index }));
    updateField.mutate({
      projectId: project.id,
      fieldId: STATUS_FIELD_ID,
      configJson: buildFieldConfigJson(statusField, renumbered),
    });
  };

  const move = (index: number, delta: number) => {
    const target = index + delta;
    if (target < 0 || target >= statuses.length) return;
    const reordered = [...statuses];
    const [moved] = reordered.splice(index, 1);
    reordered.splice(target, 0, moved);
    persist(reordered);
  };

  const saveStatus = (label: string, color: string) => {
    if (!editTarget) return;
    if (editTarget.mode === "add") {
      persist([...statuses, { id: newStatusId(), label, color, sortOrder: statuses.length }]);
    } else {
      persist(statuses.map((s) => (s.id === editTarget.option.id ? { ...s, label, color } : s)));
    }
  };

  const requestDelete = (option: PlainSelectOption) => {
    if (!project) return;
    // The server refuses to strand tasks in a removed status, so a count that is out of date
    // here ends in its message.
    if (taskCounts?.get(option.id)?.count) {
      setMigrateFrom(option);
      return;
    }
    confirmDestructive({
      title: "Delete status",
      message: `"${option.label}" will be removed from this project.`,
      confirmLabel: "Delete status",
      onConfirm: () => deleteStatus.mutate({ projectId: project.id, statusId: option.id }),
    });
  };

  const migrateAndDelete = (targetId: string) => {
    if (!migrateFrom || !project) return;
    setMigrateFrom(null);
    deleteStatus.mutate({
      projectId: project.id,
      statusId: migrateFrom.id,
      moveToStatusId: targetId,
    });
  };

  if (!project) {
    return (
      <Screen background="grouped" header={<ScreenHeader title="Settings" />}>
        <ScreenScroll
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

  const busy = updateField.isPending || deleteStatus.isPending;
  const menuIndex = statuses.findIndex((status) => status.id === menuStatusId);
  const menuStatus = statuses[menuIndex];

  const statusActions = (option: PlainSelectOption, index: number): ActionItem[] => [
    {
      icon: ArrowUp,
      label: "Move up",
      disabled: index === 0,
      onPress: () => move(index, -1),
    },
    {
      icon: ArrowDown,
      label: "Move down",
      disabled: index === statuses.length - 1,
      onPress: () => move(index, 1),
    },
    {
      icon: HEADER_ICONS.edit,
      label: "Edit",
      onPress: () => setEditTarget({ mode: "edit", option }),
    },
    ...(isRequiredStatusOption(option)
      ? [
          {
            icon: Lock,
            label: "Delete",
            sublabel: "Every project needs this status",
            disabled: true,
            onPress: () => {},
          },
        ]
      : [
          {
            icon: HEADER_ICONS.trash,
            label: "Delete",
            isDanger: true,
            onPress: () => requestDelete(option),
          },
        ]),
  ];

  const statusFooter = !statusField
    ? "This project has no status field, so there is nothing to edit here. It has to be restored on the web app before statuses can be added."
    : statuses.length === 0
      ? "This project has no statuses yet."
      : "The order here is the order of the board and of every status picker. Locked statuses can be changed but not deleted, since finished tasks, repeats and blockers rely on them.";

  return (
    <Screen
      background="grouped"
      header={<ScreenHeader title="Settings" subtitle={busy ? "Saving" : project.name} />}
    >
      <ScreenScroll>
        {canManage ? null : (
          <Notice text="You need admin access to this project to change its settings." />
        )}
        {missingDoneStatus ? (
          <Notice
            alert
            text="No status in this project marks work as completed, so nothing can be finished and status changes cannot be saved. An administrator has to repair the status list."
          />
        ) : null}

        <ListGroup title="Statuses" footer={statusFooter}>
          {statuses.map((option) => {
            const inUse = taskCounts?.get(option.id);
            return (
              <ListRow
                key={option.id}
                leading={<StatusGlyph status={option} size={24} />}
                title={option.label}
                titleAccessory={
                  isRequiredStatusOption(option) ? <Lock size={14} color={T.textDim} /> : undefined
                }
                subtitle={inUse ? inUseLabel(inUse) : undefined}
                density="two"
                onPress={canManage ? () => setEditTarget({ mode: "edit", option }) : undefined}
                onMore={canManage ? () => setMenuStatusId(option.id) : undefined}
              />
            );
          })}
          {canManage && statusField ? (
            <ListRow
              icon={Plus}
              title="New status"
              muted
              onPress={() => setEditTarget({ mode: "add" })}
            />
          ) : null}
        </ListGroup>

        <ListGroup title="General">
          <ListRow
            title="Name and icon"
            subtitle={project.name}
            chevron
            onPress={() => router.push({ pathname: "/projects/create", params: { projectId: id } })}
          />
          <ListRow
            title="Members and access"
            subtitle={`${project.memberCount} member${project.memberCount === 1 ? "" : "s"}, ${
              project.visibility === "ORGANIZATION" ? "open to the organization" : "private"
            }`}
            chevron
            onPress={() => setShareOpen(true)}
          />
        </ListGroup>

        {canManage ? (
          <ListGroup>
            <ListRow
              icon={Trash}
              title="Delete project"
              destructive
              onPress={() =>
                confirmDestructive({
                  title: "Delete project",
                  message: `"${project.name}" and its ${project.taskCount} task${project.taskCount === 1 ? "" : "s"} will move to trash.`,
                  onConfirm: () =>
                    deleteProject.mutate(project.id, {
                      onSuccess: () => navigation.dispatch(StackActions.popToTop()),
                    }),
                })
              }
            />
          </ListGroup>
        ) : null}
      </ScreenScroll>

      <ActionSheet
        visible={!!menuStatus}
        onClose={() => setMenuStatusId(null)}
        title={menuStatus?.label ?? ""}
        leading={menuStatus ? <StatusGlyph status={menuStatus} size={28} /> : undefined}
        actions={menuStatus ? statusActions(menuStatus, menuIndex) : []}
      />

      <StatusEditorSheet
        visible={!!editTarget}
        onClose={() => setEditTarget(null)}
        title={editTarget?.mode === "edit" ? "Edit status" : "New status"}
        initialLabel={editTarget?.mode === "edit" ? editTarget.option.label : ""}
        initialColor={editTarget?.mode === "edit" ? editTarget.option.color : STATUS_PALETTE[0]}
        onSave={saveStatus}
      />

      <OptionPickerSheet
        visible={!!migrateFrom}
        onClose={() => setMigrateFrom(null)}
        title={migrateCount ? `Move ${inUseLabel(migrateCount)} to` : "Move the tasks to"}
        kind="status"
        options={statuses.filter((s) => s.id !== migrateFrom?.id)}
        selectedId={undefined}
        onSelect={migrateAndDelete}
      />

      <ShareSheet
        visible={shareOpen}
        onClose={() => setShareOpen(false)}
        contentType={ContentType.PROJECT}
        contentId={project.id}
      />
    </Screen>
  );
}

function Notice({ text, alert = false }: { text: string; alert?: boolean }) {
  const T = useTheme();
  const color = alert ? T.red : T.textDim;
  const Icon = alert ? Warning : Lock;
  return (
    <View style={styles.notice} accessibilityRole={alert ? "alert" : undefined}>
      <Icon size={18} color={color} />
      <AppText variant="subhead" style={[styles.noticeText, { color }]}>
        {text}
      </AppText>
    </View>
  );
}

const styles = StyleSheet.create({
  notice: { flexDirection: "row", gap: SPACE.sm, paddingHorizontal: GUTTER },
  noticeText: { flex: 1 },
});
