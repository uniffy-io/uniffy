import React from "react";
import { ChoiceSheet } from "@shared/components/ChoiceSheet";
import { TASK_TYPES } from "@features/projects/taskTypes";

const CHOICES = TASK_TYPES.map(({ value, label, Icon, description }) => ({
  value,
  label,
  subtitle: description,
  icon: Icon,
}));

export function TaskTypePickerSheet({
  visible,
  onClose,
  selectedType,
  onSelect,
}: {
  visible: boolean;
  onClose: () => void;
  selectedType: string;
  onSelect: (taskType: string) => void;
}) {
  return (
    <ChoiceSheet
      visible={visible}
      onClose={onClose}
      title="Task type"
      choices={CHOICES}
      value={selectedType}
      onSelect={onSelect}
    />
  );
}
