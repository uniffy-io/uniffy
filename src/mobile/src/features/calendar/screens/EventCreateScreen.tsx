import React, { useState } from "react";
import { useLocalSearchParams } from "expo-router";
import { RecurrenceEditScope } from "@uniffy/proto/cal/v1/calendar_pb";
import { EventPlaceGroup } from "@features/calendar/components/EventPlaceGroup";
import { EventRepeatGroup } from "@features/calendar/components/EventRepeatGroup";
import { EventStateOptions, isPlainEvent } from "@features/calendar/components/EventStateOptions";
import { EventTimeGroup } from "@features/calendar/components/EventTimeGroup";
import { TemplatePickerSheet } from "@features/calendar/components/TemplatePickerSheet";
import { useEventTemplates } from "@features/calendar/useCalendar";
import { useEventForm } from "@features/calendar/useEventForm";
import type { EventFormParams } from "@features/calendar/useEventForm";
import { NotOpened } from "@shared/components/ErrorState";
import { FormTitleInput } from "@shared/components/FormTitleInput";
import { HEADER_ICONS } from "@shared/components/headerIcons";
import { ListGroup } from "@shared/components/ListGroup";
import { Screen } from "@shared/components/Screen";
import { ScreenHeader } from "@shared/components/ScreenHeader";
import { ScreenScroll } from "@shared/components/ScreenScroll";
import { EditorField, EditorFieldTools } from "@shared/editor/EditorField";
import { useOffline } from "@shared/hooks/useOffline";
import { readState } from "@shared/lib/failedRead";

// The route carries the number of the enum as text.
const SCOPE_LABEL: Record<string, string | undefined> = {
  [RecurrenceEditScope.THIS_EVENT]: "Only this event",
  [RecurrenceEditScope.ALL_EVENTS]: "The whole series",
  [RecurrenceEditScope.THIS_AND_FOLLOWING]: "This and following events",
};

export function CreateEventScreen() {
  const params = useLocalSearchParams<EventFormParams>();
  const form = useEventForm(params);
  const { fields, patch, isEditing, eventQuery } = form;
  const [templatesOpen, setTemplatesOpen] = useState(false);
  const [more, setMore] = useState(false);
  const offline = useOffline();
  const templates = useEventTemplates();
  // The sheet says why there are none to choose from.
  const offersTemplates = templates.data ? templates.data.length > 0 : templates.isError || offline;

  return (
    <Screen
      background="grouped"
      header={
        <ScreenHeader
          title={isEditing ? "Edit event" : "New event"}
          // The sheet before this page asked how far the save reaches, and here is the reminder.
          subtitle={SCOPE_LABEL[params.recurrenceEditScope ?? ""]}
          primary={{
            label: isEditing ? "Save" : "Create",
            onPress: () => void form.save(),
            disabled: !form.canSave && !form.isSaving,
            busy: form.isSaving,
          }}
          menu={
            !isEditing && offersTemplates
              ? [
                  {
                    items: [
                      {
                        key: "template",
                        label: "Use a template",
                        icon: HEADER_ICONS.copy,
                        onPress: () => setTemplatesOpen(true),
                      },
                    ],
                  },
                ]
              : undefined
          }
        />
      }
    >
      <ScreenScroll
        keyboard
        toolsHeight={form.description.toolsHeight}
        state={isEditing ? readState(eventQuery) : "ready"}
        error={
          <NotOpened
            what="event"
            error={eventQuery.error}
            retrying={eventQuery.isFetching}
            onRetry={() => void eventQuery.refetch()}
          />
        }
      >
        <FormTitleInput
          value={fields.title}
          onChangeText={(title) => patch({ title })}
          placeholder="Event title"
          autoFocus={!isEditing}
        />
        <EventTimeGroup form={form} />
        <EventPlaceGroup form={form} more={more} onToggleMore={() => setMore(!more)} />
        <EventRepeatGroup form={form} more={more} />
        {isEditing ? null : (
          <ListGroup title="Description">
            <EditorField text={form.description} placeholder="Agenda, links, notes" />
          </ListGroup>
        )}
        {more || !isPlainEvent(fields) ? (
          <EventStateOptions value={fields} onChange={patch} />
        ) : null}
      </ScreenScroll>
      {isEditing ? null : <EditorFieldTools text={form.description} />}
      <TemplatePickerSheet
        visible={templatesOpen}
        onClose={() => setTemplatesOpen(false)}
        onApply={form.applyTemplate}
      />
    </Screen>
  );
}
