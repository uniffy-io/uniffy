import React, { useState } from "react";
import { CalendarTargetSheet } from "@features/calendar/components/CalendarTargetSheet";
import { ChoiceSheet } from "@shared/components/ChoiceSheet";
import { ColorDot } from "@shared/components/ColorDot";
import { InputRow } from "@features/calendar/components/InputRow";
import { useCategories } from "@features/calendar/useCalendar";
import type { EventForm } from "@features/calendar/useEventForm";
import { RoomPickerSheet } from "@features/rooms/components/RoomPickerSheet";
import { useRooms } from "@features/rooms/useRooms";
import { TagPickerSheet } from "@features/tags/components/TagPickerSheet";
import { useTags } from "@features/tags/useTags";
import { ListGroup } from "@shared/components/ListGroup";
import { ListRow } from "@shared/components/ListRow";
import { MoreFieldsRow } from "@shared/components/MoreFieldsRow";
import { PartRow } from "@shared/components/PartState";
import { SubjectAvatarStack } from "@shared/directory/SubjectAvatarStack";
import { SubjectPickerSheet } from "@shared/directory/SubjectPickerSheet";
import { useDirectory } from "@shared/directory/useDirectory";
import { toggled } from "@shared/lib/toggled";

const NO_CATEGORY = { value: "", label: "None", muted: true };

/**
 * Where an event is filed, who comes and where they meet. What few events need stays folded until
 * it has a value.
 */
export function EventPlaceGroup({
  form,
  more,
  onToggleMore,
}: {
  form: EventForm;
  more: boolean;
  onToggleMore: () => void;
}) {
  const { fields, patch, calendar, event, span } = form;
  const [sheet, setSheet] = useState<
    "calendar" | "category" | "people" | "room" | "tags" | undefined
  >();
  const close = () => setSheet(undefined);
  // The field stays while someone empties it, or the keyboard would lose it in the middle.
  const [hadLocation, setHadLocation] = useState(false);
  if (fields.location && !hadLocation) setHadLocation(true);

  const categoriesQuery = useCategories();
  const categories = categoriesQuery.data ?? [];
  const category = categories.find((candidate) => candidate.id === fields.categoryId);
  const rooms = useRooms().data;
  const roomName =
    rooms?.find((room) => room.id === fields.roomId)?.name ??
    (event?.roomId === fields.roomId ? event?.roomName : undefined) ??
    "Chosen";
  const allTags = useTags("").data ?? [];
  const tagNames = fields.tagIds.flatMap(
    (id) => [...allTags, ...(event?.tags ?? [])].find((tag) => tag.id === id)?.name ?? [],
  );
  const { byId: people } = useDirectory(fields.attendeeIds);
  const [firstPerson] = fields.attendeeIds;

  return (
    <>
      <ListGroup
        footer={calendar ? "Members of the calendar and invited people can open it." : undefined}
      >
        {calendar ? (
          <ListRow
            title="Calendar"
            value={calendar.label}
            trailing={<ColorDot color={calendar.color} />}
            chevron={form.canPickCalendar}
            onPress={form.canPickCalendar ? () => setSheet("calendar") : undefined}
          />
        ) : (
          <PartRow title="Calendar" query={form.calendarsQuery} />
        )}
        {form.isEditing ? null : (
          <ListRow
            title="Invitees"
            value={
              fields.attendeeIds.length === 0
                ? "Add"
                : fields.attendeeIds.length === 1
                  ? people.get(firstPerson)?.name
                  : undefined
            }
            trailing={
              fields.attendeeIds.length > 0 ? (
                <SubjectAvatarStack subjectIds={fields.attendeeIds} size={24} max={5} />
              ) : undefined
            }
            accessibilityLabel={`Invitees, ${fields.attendeeIds.length}`}
            chevron
            onPress={() => setSheet("people")}
          />
        )}
        <ListRow
          title="Room"
          value={fields.roomId ? roomName : "Add"}
          chevron
          onPress={() => setSheet("room")}
        />
        {more || hadLocation ? (
          <InputRow
            label="Location"
            value={fields.location}
            onChangeText={(location) => patch({ location })}
            placeholder="Add"
            returnKeyType="done"
          />
        ) : null}
        {categories.length > 0 && (more || category) ? (
          <ListRow
            title="Category"
            value={category?.name ?? "Add"}
            trailing={category ? <ColorDot color={category.color} /> : undefined}
            chevron
            onPress={() => setSheet("category")}
          />
        ) : more || fields.categoryId ? (
          <PartRow title="Category" query={categoriesQuery} quiet />
        ) : null}
        {more || tagNames.length > 0 ? (
          <ListRow
            title="Tags"
            value={tagNames.length > 0 ? tagNames.join(", ") : "Add"}
            chevron
            onPress={() => setSheet("tags")}
          />
        ) : null}
        <MoreFieldsRow open={more} onToggle={onToggleMore} />
      </ListGroup>

      <CalendarTargetSheet
        visible={sheet === "calendar"}
        onClose={close}
        calendars={form.writable}
        selectedId={calendar?.id ?? ""}
        onSelect={(calendarId) => patch({ calendarId })}
      />
      <ChoiceSheet
        visible={sheet === "category"}
        onClose={close}
        title="Category"
        choices={[
          NO_CATEGORY,
          ...categories.map(({ id, name, color }) => ({
            value: id,
            label: name,
            leading: <ColorDot color={color} />,
          })),
        ]}
        value={fields.categoryId ?? ""}
        onSelect={(id) => patch({ categoryId: id || undefined })}
      />
      <SubjectPickerSheet
        visible={sheet === "people"}
        onClose={close}
        title="Invite people"
        selectedIds={fields.attendeeIds}
        onToggle={(id) => patch({ attendeeIds: toggled(fields.attendeeIds, id) })}
      />
      <RoomPickerSheet
        visible={sheet === "room"}
        onClose={close}
        selectedRoomId={fields.roomId}
        onSelect={(roomId) => patch({ roomId })}
        startIso={span.start.toISOString()}
        endIso={span.end.toISOString()}
      />
      <TagPickerSheet
        visible={sheet === "tags"}
        onClose={close}
        selectedIds={fields.tagIds}
        onToggle={(id) => patch({ tagIds: toggled(fields.tagIds, id) })}
      />
    </>
  );
}
