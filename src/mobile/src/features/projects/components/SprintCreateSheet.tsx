import React, { useState } from "react";
import { StyleSheet, View } from "react-native";
import { BottomSheet } from "@shared/components/BottomSheet";
import { Button } from "@shared/components/Button";
import { ListGroup } from "@shared/components/ListGroup";
import { SheetHeader } from "@shared/components/SheetHeader";
import { SheetScroll } from "@shared/components/SheetScroll";
import { TextField } from "@shared/components/TextField";
import { GUTTER, SPACE } from "@theme/tokens";
import { DateRow } from "@features/calendar/components/DateRow";
import { useCreateSprint } from "@features/projects/useProjectMutations";

const EMPTY = {
  name: "",
  goal: "",
  startDate: null as string | null,
  endDate: null as string | null,
};

/** Name, goal and dates of a sprint that is about to be planned. */
export function SprintCreateSheet({
  visible,
  projectId,
  sprintCount,
  onClose,
}: {
  visible: boolean;
  projectId: string;
  /** How many the project has already. The hint for the name counts on. */
  sprintCount: number;
  onClose: () => void;
}) {
  const createSprint = useCreateSprint();
  const [draft, setDraft] = useState(EMPTY);
  const change = (part: Partial<typeof EMPTY>) => setDraft((prev) => ({ ...prev, ...part }));
  const name = draft.name.trim();

  const submit = () => {
    if (!name || createSprint.isPending) return;
    createSprint.mutate(
      {
        projectId,
        name,
        goal: draft.goal.trim() || undefined,
        startDate: draft.startDate ?? undefined,
        endDate: draft.endDate ?? undefined,
      },
      {
        onSuccess: () => {
          setDraft(EMPTY);
          onClose();
        },
      },
    );
  };

  return (
    <BottomSheet visible={visible} onClose={onClose}>
      <SheetHeader title="New sprint" />
      <SheetScroll contentContainerStyle={styles.body}>
        <View style={styles.fields}>
          <TextField
            label="Name"
            value={draft.name}
            onChangeText={(text) => change({ name: text })}
            placeholder={`Sprint ${sprintCount + 1}`}
            autoFocus
          />
          <TextField
            label="Goal"
            value={draft.goal}
            onChangeText={(text) => change({ goal: text })}
            placeholder="What it should reach (optional)"
          />
        </View>
        <ListGroup>
          <DateRow
            title="Starts"
            value={draft.startDate}
            onChange={(startDate) => change({ startDate })}
          />
          <DateRow title="Ends" value={draft.endDate} onChange={(endDate) => change({ endDate })} />
        </ListGroup>
        <View style={styles.submit}>
          <Button
            full
            label="Create"
            onPress={submit}
            disabled={!name}
            busy={createSprint.isPending}
          />
        </View>
      </SheetScroll>
    </BottomSheet>
  );
}

const styles = StyleSheet.create({
  body: { gap: SPACE.lg, paddingTop: SPACE.xs },
  fields: { gap: SPACE.lg, paddingHorizontal: GUTTER },
  submit: { paddingHorizontal: GUTTER },
});
