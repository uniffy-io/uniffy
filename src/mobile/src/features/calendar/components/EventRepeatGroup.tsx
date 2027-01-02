import React, { useState } from "react";
import { StyleSheet, View } from "react-native";
import { ChoiceSheet } from "@shared/components/ChoiceSheet";
import { InputRow } from "@features/calendar/components/InputRow";
import { MeetingChannelPicker } from "@features/calendar/components/MeetingChannelPicker";
import { RecurrenceSheet } from "@features/calendar/components/RecurrenceSheet";
import { ReminderChips, reminderLabel } from "@features/calendar/components/ReminderChips";
import { recurrenceLabel } from "@features/calendar/eventDisplay";
import type { EventForm, MeetingMode } from "@features/calendar/useEventForm";
import { BottomSheet } from "@shared/components/BottomSheet";
import { ListGroup } from "@shared/components/ListGroup";
import { ListRow } from "@shared/components/ListRow";
import { SheetHeader } from "@shared/components/SheetHeader";
import { GUTTER, SPACE } from "@theme/tokens";

const MEETING: { value: MeetingMode; label: string; subtitle?: string; muted?: boolean }[] = [
  { value: "none", label: "None", muted: true },
  { value: "channel", label: "Uniffy call", subtitle: "In a channel, with its chat" },
  { value: "link", label: "Link", subtitle: "To a call somewhere else" },
];

/** What happens around an event: its series, its reminders and its call. Folded, those it has. */
export function EventRepeatGroup({ form, more }: { form: EventForm; more: boolean }) {
  const { fields, patch } = form;
  const [sheet, setSheet] = useState<"repeat" | "reminders" | "call" | undefined>();
  const close = () => setSheet(undefined);
  const noReminder = form.isEditing ? "Add" : "Your default";
  const repeat = more || !!form.recurrence || form.ruleMoved;
  const reminders = more || fields.reminders.length > 0;
  const call = more || fields.meetingMode !== "none";
  if (!repeat && !reminders && !call) return null;

  return (
    <>
      <ListGroup
        footer={
          form.ruleMoved
            ? `The days of the series moved with the date. They were: ${recurrenceLabel(fields.recurrence, form.zone)}.`
            : undefined
        }
      >
        {repeat ? (
          <ListRow
            title="Repeat"
            value={recurrenceLabel(form.recurrence, form.zone) || "Never"}
            chevron
            onPress={() => setSheet("repeat")}
          />
        ) : null}
        {reminders ? (
          <ListRow
            title="Reminders"
            value={
              fields.reminders.length > 0
                ? fields.reminders.map(reminderLabel).join(", ")
                : noReminder
            }
            chevron
            onPress={() => setSheet("reminders")}
          />
        ) : null}
        {call ? (
          <ListRow
            title="Online call"
            value={
              fields.meetingMode === "none"
                ? "Add"
                : MEETING.find(({ value }) => value === fields.meetingMode)?.label
            }
            chevron
            onPress={() => setSheet("call")}
          />
        ) : null}
        {fields.meetingMode === "link" ? (
          <InputRow
            label="Link"
            value={fields.meetingUrl}
            onChangeText={(meetingUrl) => patch({ meetingUrl })}
            placeholder="https://"
            autoCapitalize="none"
            autoCorrect={false}
            keyboardType="url"
            returnKeyType="done"
          />
        ) : null}
        {fields.meetingMode === "channel" ? (
          <MeetingChannelPicker
            selectedChannelId={fields.channelId}
            onSelect={(channelId) => patch({ channelId, channelAutoCreated: false })}
            onCreateRoom={(channelId) => patch({ channelId, channelAutoCreated: true })}
            eventTitle={fields.title}
          />
        ) : null}
      </ListGroup>

      <RecurrenceSheet
        visible={sheet === "repeat"}
        onClose={close}
        value={form.recurrence}
        onChange={form.setRecurrence}
        startKey={form.startKey}
        zone={form.zone}
      />
      <BottomSheet visible={sheet === "reminders"} onClose={close}>
        <SheetHeader
          title="Reminders"
          subtitle={form.isEditing ? undefined : "Without a choice your default reminders apply."}
          actions={[{ label: "Done", onPress: close }]}
        />
        <View style={styles.reminders}>
          <ReminderChips value={fields.reminders} onChange={(reminders) => patch({ reminders })} />
        </View>
      </BottomSheet>
      <ChoiceSheet
        visible={sheet === "call"}
        onClose={close}
        title="Online call"
        choices={MEETING}
        value={fields.meetingMode}
        onSelect={form.setMeetingMode}
      />
    </>
  );
}

const styles = StyleSheet.create({
  reminders: { paddingHorizontal: GUTTER, paddingTop: SPACE.xs, paddingBottom: SPACE.lg },
});
