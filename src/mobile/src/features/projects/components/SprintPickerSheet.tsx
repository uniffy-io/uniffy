import React from "react";
import { FlagBanner, Stack } from "phosphor-react-native";
import { ChoiceSheet } from "@shared/components/ChoiceSheet";
import { StatusPill } from "@shared/components/StatusPill";
import { SPRINT_TONE } from "@features/projects/components/SprintHeader";
import { SPRINT_STATUS_LABEL } from "@features/projects/projectsSerializer";
import type { SerializedSprint } from "@features/projects/projectsSerializer";

const BACKLOG = "";

export function SprintPickerSheet({
  visible,
  onClose,
  sprints,
  selectedId,
  onSelect,
}: {
  visible: boolean;
  onClose: () => void;
  sprints: SerializedSprint[];
  selectedId: string | undefined;
  onSelect: (sprintId: string | null) => void;
}) {
  return (
    <ChoiceSheet
      visible={visible}
      onClose={onClose}
      title="Sprint"
      subtitle={sprints.length === 0 ? "This project has no sprints yet." : undefined}
      choices={[
        { value: BACKLOG, label: "Backlog", subtitle: "In no sprint", icon: Stack, muted: true },
        ...sprints.map((sprint) => ({
          value: sprint.id,
          label: sprint.name,
          subtitle: `${sprint.completedTaskCount} of ${sprint.taskCount} done${
            sprint.goal ? `, ${sprint.goal}` : ""
          }`,
          icon: FlagBanner,
          trailing: (
            <StatusPill
              label={SPRINT_STATUS_LABEL[sprint.status]}
              tone={SPRINT_TONE[sprint.status]}
            />
          ),
        })),
      ]}
      value={selectedId || BACKLOG}
      onSelect={(sprintId) => onSelect(sprintId || null)}
    />
  );
}
