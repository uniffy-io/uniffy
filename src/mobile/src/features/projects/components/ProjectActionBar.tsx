import React, { useState } from "react";
import { CheckCircle, Flag } from "phosphor-react-native";
import { ActionBar } from "@shared/components/ActionBar";
import { ActionSheet } from "@shared/components/ActionSheet";
import { HEADER_ICONS } from "@shared/components/headerIcons";
import { SubjectPickerSheet } from "@shared/directory/SubjectPickerSheet";
import { confirmDestructive } from "@shared/lib/confirmDestructive";
import { OptionPickerSheet } from "@features/projects/components/OptionPickerSheet";
import { useAssigneePinnedRows } from "@features/projects/useAssigneePinnedRows";
import { useDeleteTasks } from "@features/projects/useProjectMutations";
import type { ProjectDetailState } from "@features/projects/useProjectDetailState";

// Bulk assignment replaces every selected task's list, so nobody shows as picked in its sheet.
const NO_IDS: string[] = [];

/** What stands at the bottom of a project: picked tasks first, then changes to the open view. */
export function hasActionBar({ selecting, views }: ProjectDetailState): boolean {
  return selecting || (views.dirty && !!views.active);
}

export function ProjectActionBar({
  state,
  onSaveAs,
}: {
  state: ProjectDetailState;
  onSaveAs: () => void;
}) {
  const { selecting, views } = state;
  if (selecting) return <SelectionBar state={state} />;
  if (!views.dirty || !views.active) return null;
  const owned = views.ownsView(views.active);
  return (
    <ActionBar
      title="View changed"
      onClose={views.discard}
      closeLabel="Discard changes"
      actions={[
        {
          key: "save-as",
          label: "Save as new",
          kind: owned ? "default" : "primary",
          disabled: views.saving,
          onPress: onSaveAs,
        },
        ...(owned
          ? [
              {
                key: "save",
                label: "Save",
                kind: "primary" as const,
                busy: views.saving,
                onPress: () => void views.save(),
              },
            ]
          : []),
      ]}
      testID="view-changes"
    />
  );
}

function SelectionBar({ state }: { state: ProjectDetailState }) {
  const { id, selectedIds, updateSelected, clearSelection } = state;
  const [sheet, setSheet] = useState<"status" | "priority" | "assignees" | "more" | null>(null);
  const deleteTasks = useDeleteTasks();
  const close = () => setSheet(null);
  const none = selectedIds.length === 0;
  const picked = `${selectedIds.length} task${selectedIds.length === 1 ? "" : "s"}`;

  const pinned = useAssigneePinnedRows({
    selectedIds: NO_IDS,
    onAssignToMe: (userId) => {
      updateSelected({ assigneeIds: [userId] });
      close();
    },
  });

  return (
    <>
      <ActionBar
        replacesBar
        title={none ? "Select tasks" : `${selectedIds.length} selected`}
        onClose={clearSelection}
        closeLabel="Stop selecting"
        actions={[
          {
            key: "status",
            label: "Set status",
            icon: CheckCircle,
            disabled: none,
            onPress: () => setSheet("status"),
          },
          {
            key: "assign",
            label: "Assign",
            icon: HEADER_ICONS.person.Icon,
            disabled: none,
            onPress: () => setSheet("assignees"),
          },
          {
            key: "more",
            label: "More actions",
            icon: HEADER_ICONS.more.Icon,
            disabled: none,
            onPress: () => setSheet("more"),
          },
        ]}
        testID="selection-bar"
      />

      <OptionPickerSheet
        visible={sheet === "status"}
        onClose={close}
        title={`Status of ${picked}`}
        kind="status"
        options={state.statusOptions}
        selectedId={undefined}
        onSelect={(status) => updateSelected({ status })}
      />

      <OptionPickerSheet
        visible={sheet === "priority"}
        onClose={close}
        title={`Priority of ${picked}`}
        kind="priority"
        options={state.priorityOptions}
        selectedId={undefined}
        onSelect={(priority) => updateSelected({ priority })}
      />

      <SubjectPickerSheet
        visible={sheet === "assignees"}
        onClose={close}
        title={`Assign ${picked}`}
        selectedIds={NO_IDS}
        busy={state.updatingSelected}
        onToggle={(subjectId) => {
          updateSelected({ assigneeIds: [subjectId] });
          close();
        }}
        pinned={pinned}
      />

      <ActionSheet
        visible={sheet === "more"}
        onClose={close}
        title={picked}
        actions={[
          {
            icon: Flag,
            label: "Set priority",
            keepOpen: true,
            onPress: () => setSheet("priority"),
          },
          {
            icon: HEADER_ICONS.trash,
            label: `Delete ${picked}`,
            isDanger: true,
            onPress: () =>
              confirmDestructive({
                title: "Delete tasks",
                message: `${picked} will move to trash.`,
                onConfirm: () =>
                  deleteTasks.mutate(
                    { projectId: id, taskIds: selectedIds },
                    { onSuccess: clearSelection },
                  ),
              }),
          },
        ]}
      />
    </>
  );
}
