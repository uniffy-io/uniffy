import React, { useState } from "react";
import { ScrollView, StyleSheet, View } from "react-native";
import { BottomSheet } from "@shared/components/BottomSheet";
import { Button } from "@shared/components/Button";
import { Chip } from "@shared/components/Chip";
import { ListRow } from "@shared/components/ListRow";
import { SheetHeader } from "@shared/components/SheetHeader";
import { SheetRow } from "@shared/components/SheetRow";
import { GUTTER, SPACE } from "@theme/tokens";
import type { SerializedSprint, SerializedTask } from "@features/projects/projectsSerializer";

const BACKLOG = "__backlog__";

/**
 * Closing a sprint has to say what happens to the work that did not make it.
 * Each unfinished task picks its own destination, defaulting to the backlog,
 * and only then is the sprint closed.
 */
export function SprintCompleteSheet({
  visible,
  onClose,
  sprint,
  incompleteTasks,
  openSubtasks,
  plannedSprints,
  projectSlug,
  busy,
  onConfirm,
}: {
  visible: boolean;
  onClose: () => void;
  sprint: SerializedSprint;
  incompleteTasks: SerializedTask[];
  /** Unfinished subtasks. They are not planned on their own, so they are only counted. */
  openSubtasks: number;
  plannedSprints: SerializedSprint[];
  projectSlug: string;
  busy: boolean;
  onConfirm: (moves: { taskId: string; sprintId: string | null }[]) => void;
}) {
  const [destinations, setDestinations] = useState<Record<string, string>>({});
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const options = [{ id: BACKLOG, name: "Backlog" }, ...plannedSprints];

  const close = () => {
    setDestinations({});
    setExpandedId(null);
    onClose();
  };

  const destinationOf = (taskId: string) =>
    options.find((option) => option.id === destinations[taskId]) ?? options[0];

  const confirm = () =>
    onConfirm(
      incompleteTasks.map((task) => {
        const { id } = destinationOf(task.id);
        return { taskId: task.id, sprintId: id === BACKLOG ? null : id };
      }),
    );

  const count = `${incompleteTasks.length} unfinished task${incompleteTasks.length === 1 ? "" : "s"}`;
  const allDone =
    openSubtasks === 0
      ? "Every task in this sprint is done."
      : `${openSubtasks} unfinished subtask${openSubtasks === 1 ? " stays" : "s stay"} in this sprint.`;

  return (
    <BottomSheet visible={visible} onClose={close}>
      <SheetHeader
        title={`Complete ${sprint.name}`}
        subtitle={
          incompleteTasks.length === 0
            ? allDone
            : plannedSprints.length === 0
              ? `${count} will move back to the backlog.`
              : `${count}. Choose where each one goes.`
        }
      />

      <ScrollView keyboardShouldPersistTaps="handled" style={styles.list}>
        {incompleteTasks.map((task) => {
          const expanded = expandedId === task.id;
          const destination = destinationOf(task.id);
          return (
            <React.Fragment key={task.id}>
              <ListRow
                title={task.title}
                subtitle={`${projectSlug}-${task.number}`}
                separator={false}
                trailing={
                  plannedSprints.length > 0 ? (
                    <Chip
                      label={destination.name}
                      caret
                      selected={expanded}
                      onPress={() => setExpandedId(expanded ? null : task.id)}
                      accessibilityLabel={`${task.title} goes to ${destination.name}`}
                      style={styles.destination}
                    />
                  ) : undefined
                }
              />
              {expanded
                ? options.map((option) => (
                    <View key={option.id} style={styles.option}>
                      <SheetRow
                        title={option.name}
                        selected={destination.id === option.id}
                        onPress={() => {
                          setDestinations((prev) => ({ ...prev, [task.id]: option.id }));
                          setExpandedId(null);
                        }}
                      />
                    </View>
                  ))
                : null}
            </React.Fragment>
          );
        })}
      </ScrollView>

      <View style={styles.footer}>
        <Button full label="Complete sprint" onPress={confirm} busy={busy} />
      </View>
    </BottomSheet>
  );
}

const styles = StyleSheet.create({
  // Gives way to the button, which has to stay on screen.
  list: { flexShrink: 1 },
  destination: { maxWidth: 150 },
  option: { paddingLeft: GUTTER },
  footer: { paddingHorizontal: GUTTER, paddingTop: SPACE.md },
});
