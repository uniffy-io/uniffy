import React, { useState } from "react";
import { Alert, Linking, StyleSheet, View } from "react-native";
import { router, useLocalSearchParams, useNavigation } from "expo-router";
import {
  ArrowsClockwise,
  Bell,
  Clock,
  Door,
  MapPin,
  PencilSimpleSlash,
  VideoCamera,
} from "phosphor-react-native";
import type { Icon as PhosphorIcon } from "phosphor-react-native";
import type { AttendeeStatus, RecurrenceEditScope } from "@uniffy/proto/cal/v1/calendar_pb";
import { ContentType } from "@uniffy/proto/common/v1/common_pb";
import { useAuth } from "@core/providers/AuthContext";
import { useIsBookmarked, useToggleBookmark } from "@features/bookmarks/useBookmarks";
import { providerEditNote } from "@features/calendar/calendarList";
import { formatCalendarDate } from "@features/calendar/calendarSerializer";
import type { SerializedAttendee } from "@features/calendar/calendarSerializer";
import { EventActivityList } from "@features/calendar/components/EventActivityList";
import { RecurrenceScopeSheet } from "@features/calendar/components/RecurrenceScopeSheet";
import { ReminderChips, reminderLabel } from "@features/calendar/components/ReminderChips";
import { RsvpControl } from "@features/calendar/components/RsvpControl";
import {
  eventDisplayState,
  eventTimeLabel,
  recurrenceLabel,
} from "@features/calendar/eventDisplay";
import {
  eventDays,
  eventZone,
  firstOccurrenceDate,
  occurrenceSpan,
} from "@features/calendar/eventTimes";
import { eventRow } from "@features/calendar/eventRow";
import { RSVP_STATE } from "@features/calendar/rsvp";
import { useCalendars, useCategories, useEvent } from "@features/calendar/useCalendar";
import {
  useAddAttendees,
  useCreateEventTemplate,
  useDeleteEvent,
  useRemoveAttendees,
  useUpdateAttendeeStatus,
  useUpdateEvent,
} from "@features/calendar/useCalendarMutations";
import { useCall } from "@features/calls/CallContext";
import { useActiveCall } from "@features/calls/useCallsState";
import { useCommentsAction } from "@shared/comments/useCommentsAction";
import { amenityLine, repeatsRoom, seatsLabel } from "@shared/lib/roomFacts";
import { AccessLost } from "@shared/components/AccessLost";
import { AppText } from "@shared/components/AppText";
import { Avatar } from "@shared/components/Avatar";
import { BottomSheet } from "@shared/components/BottomSheet";
import { Button } from "@shared/components/Button";
import { NotOpened } from "@shared/components/ErrorState";
import { HEADER_ICONS } from "@shared/components/headerIcons";
import { ListGroup } from "@shared/components/ListGroup";
import { ListRow } from "@shared/components/ListRow";
import { bookmarkItem, referenceLinkItem } from "@shared/components/menuItems";
import { PageTitle } from "@shared/components/PageTitle";
import { Rows } from "@shared/components/Rows";
import { Screen } from "@shared/components/Screen";
import { ScreenHeader } from "@shared/components/ScreenHeader";
import type { HeaderMenuItem } from "@shared/components/screenHeaderTypes";
import { ScreenScroll } from "@shared/components/ScreenScroll";
import { SectionHeader } from "@shared/components/SectionHeader";
import { SheetHeader } from "@shared/components/SheetHeader";
import { StatusPill } from "@shared/components/StatusPill";
import type { PillTone } from "@shared/components/StatusPill";
import { SubjectPickerSheet } from "@shared/directory/SubjectPickerSheet";
import { useDirectory } from "@shared/directory/useDirectory";
import { DescriptionSection } from "@shared/editor/DescriptionSection";
import { useLostAccess } from "@shared/hooks/useLostAccess";
import { useScreenFocused } from "@shared/hooks/useScreenFocused";
import { useTheme } from "@shared/hooks/useTheme";
import { alertFailure } from "@shared/lib/alertFailure";
import { CONTENT_ICONS } from "@shared/lib/contentIcons";
import { confirmDestructive } from "@shared/lib/confirmDestructive";
import { readState } from "@shared/lib/failedRead";
import { sanitizeMentionLabel } from "@shared/mentions/mentionLabel";
import { openRoute } from "@shared/navigation/openRoute";
import { roleCanDelete, roleCanEdit } from "@shared/permissions/contentRoles";
import { useShareAction } from "@shared/permissions/useShareAction";
import { useLiveReading } from "@shared/realtime/useLiveReading";
import { GUTTER, SPACE } from "@theme/tokens";

const SHORTEST_TEMPLATE_MIN = 5;
// A long guest list folds, so what follows it stays within reach.
const ATTENDEES_SHOWN = 8;

const LINKED: Record<string, { icon: PhosphorIcon; label: string; path: string }> = {
  note: { icon: CONTENT_ICONS.NOTE, label: "Note", path: "/notes" },
  file: { icon: CONTENT_ICONS.FILE, label: "File", path: "/files" },
  chat: { icon: CONTENT_ICONS.CHAT, label: "Chat", path: "/chat" },
};

export function EventDetailScreen() {
  const T = useTheme();
  const { id } = useLocalSearchParams<{ id: string }>();
  const navigation = useNavigation();

  const [invitePickerOpen, setInvitePickerOpen] = useState(false);
  const [scopeAction, setScopeAction] = useState<"edit" | "delete" | null>(null);
  const [draftReminders, setDraftReminders] = useState<number[] | null>(null);
  const [activityOpen, setActivityOpen] = useState(false);

  const { user, organizationId } = useAuth();
  const eventQuery = useEvent(id);
  const event = eventQuery.data;
  const { rowId, isSeries, occurrenceDate, hasLiveDescription } = eventRow(id, event);
  const eventUrn = `urn:uniffy:content:CALENDAR_EVENT:${rowId}`;

  const categoriesQuery = useCategories();
  const calendarsQuery = useCalendars();
  const deleteEvent = useDeleteEvent();
  const addAttendees = useAddAttendees();
  const removeAttendees = useRemoveAttendees();
  const updateAttendeeStatus = useUpdateAttendeeStatus();
  const updateEvent = useUpdateEvent();
  const createTemplate = useCreateEventTemplate();
  const liveCall = useActiveCall(event?.channelId);
  const { openPrejoin } = useCall();
  const bookmarked = useIsBookmarked(eventUrn).data ?? false;
  const toggleBookmark = useToggleBookmark();

  // Attendees can open an event on a calendar they cannot see, so the calendar may be missing.
  const calendar = calendarsQuery.data?.find((candidate) => candidate.id === event?.calendarId);
  const category = categoriesQuery.data?.find((candidate) => candidate.id === event?.categoryId);
  const comments = useCommentsAction(ContentType.CALENDAR_EVENT, event && rowId);
  const share = useShareAction(
    ContentType.CALENDAR_EVENT,
    event && { id: rowId, userRole: event.userRole },
    { calendarLabel: calendar?.label },
  );

  // The editor lies over this page and attaches the same document, which has one holder at a time.
  const isFocused = useScreenFocused();
  const reading = useLiveReading({
    contentType: "CALENDAR_EVENT",
    contentId: hasLiveDescription ? rowId : undefined,
    organizationId,
    answer: event?.description ?? "",
    readAt: eventQuery.dataUpdatedAt,
    enabled: isFocused && hasLiveDescription,
    canEdit: roleCanEdit(event?.userRole),
  });

  const isLost = useLostAccess(reading.status, [eventQuery], deleteEvent);
  if (isLost) return <AccessLost page="Event" />;

  if (!event) {
    return (
      <Screen header={<ScreenHeader title="Event" />}>
        <ScreenScroll
          state={readState(eventQuery)}
          error={
            <NotOpened
              what="event"
              error={eventQuery.error}
              retrying={eventQuery.isFetching}
              onRetry={() => void eventQuery.refetch()}
            />
          }
        />
      </Screen>
    );
  }

  const display = eventDisplayState(event);
  // The server decides. This only hides what it would refuse.
  const canEdit = roleCanEdit(event.userRole);
  const canDelete = roleCanDelete(event.userRole);
  const ownAnswer = event.attendees.find((attendee) => attendee.id === user?.id)?.status;
  const attendeeIds = event.attendees.map((attendee) => attendee.id);
  const editNote = providerEditNote(event, calendar);

  // The first date of a series has the plain id of the series, so a series always asks how far a
  // change reaches, and without a date in the route "this event" is that first one.
  const scopeDate = occurrenceDate ?? firstOccurrenceDate(event);
  const { start, end } = occurrenceSpan(event, occurrenceDate);
  const days = eventDays({ ...event, startTime: start.toISOString(), endTime: end.toISOString() });
  const dateLabel = formatCalendarDate(days.startKey);
  const when =
    days.endKey === days.startKey
      ? dateLabel
      : `${dateLabel} to ${formatCalendarDate(days.endKey)}`;

  const editEvent = (scope?: RecurrenceEditScope) =>
    router.push({
      pathname: "/calendar/create",
      params: {
        eventId: rowId,
        ...(scope !== undefined
          ? { recurrenceEditScope: String(scope), occurrenceDate: scopeDate }
          : {}),
      },
    });

  const removeEvent = (scope?: RecurrenceEditScope) =>
    deleteEvent.mutate(
      {
        eventId: rowId,
        recurrenceEditScope: scope,
        occurrenceDate: scope === undefined ? undefined : scopeDate,
      },
      {
        onSuccess: () => navigation.goBack(),
        onError: alertFailure("Could not delete", "The event was not deleted."),
      },
    );

  const respond = (status: AttendeeStatus) =>
    updateAttendeeStatus.mutate(
      { eventId: rowId, status },
      { onError: alertFailure("Could not respond", "Your answer was not saved.") },
    );

  const toggleAttendee = (userId: string) => {
    if (userId === event.organizerId) {
      Alert.alert("Organizer", "The organizer cannot be removed from the event.");
      return;
    }
    const { mutate } = attendeeIds.includes(userId) ? removeAttendees : addAttendees;
    mutate(
      { eventId: rowId, userIds: [userId] },
      { onError: alertFailure("Could not update attendees", "The change was not saved.") },
    );
  };

  const saveReminders = () =>
    updateEvent.mutate(
      { eventId: rowId, reminders: draftReminders ?? [] },
      {
        onSuccess: () => setDraftReminders(null),
        onError: alertFailure("Could not save", "The reminders were not saved."),
      },
    );

  const saveTemplate = () => {
    const length = new Date(event.endTime).getTime() - new Date(event.startTime).getTime();
    createTemplate.mutate(
      {
        title: event.title,
        description: reading.content || undefined,
        durationMinutes: Math.max(SHORTEST_TEMPLATE_MIN, Math.round(length / 60_000)),
        location: event.location || undefined,
        meetingUrl: event.meetingUrl || undefined,
        categoryId: event.categoryId || undefined,
      },
      {
        onSuccess: () => Alert.alert("Template saved", "New events can now start from it."),
        onError: alertFailure("Could not save template", "The template was not saved."),
      },
    );
  };

  const confirmDelete = () =>
    confirmDestructive({
      title: "Delete event",
      message: `"${event.title}" will be deleted for everyone.`,
      confirmLabel: "Delete event",
      onConfirm: () => removeEvent(),
    });

  const joinCall = () => {
    if (!event.channelId) return;
    openPrejoin({
      channelId: event.channelId,
      calendarEventId: id ?? event.id,
      channelName: event.title,
      callId: liveCall?.id,
    });
  };

  const moreItems: HeaderMenuItem[] = [
    bookmarkItem(bookmarked, () => toggleBookmark.mutate(eventUrn)),
    share.menuItem,
    referenceLinkItem(eventUrn),
    {
      key: "notes",
      label: "New meeting notes",
      icon: HEADER_ICONS.compose,
      onPress: () =>
        router.push({
          pathname: "/notes/edit",
          params: {
            initialTitle: `${event.title} - meeting notes`,
            // A mention, so the note stays linked to the event.
            initialContent: `[[[${sanitizeMentionLabel(event.title)}|${eventUrn}]]]\n${dateLabel} \u00b7 ${event.startTimeFormatted}\n\n`,
          },
        }),
    },
  ];
  const editItems: HeaderMenuItem[] = canEdit
    ? [
        {
          key: "invite",
          label: "Invite people",
          icon: HEADER_ICONS.person,
          onPress: () => setInvitePickerOpen(true),
        },
        {
          key: "template",
          label: "Save as template",
          icon: HEADER_ICONS.copy,
          onPress: saveTemplate,
        },
      ]
    : [];
  const deleteItems: HeaderMenuItem[] = canDelete
    ? [
        {
          key: "delete",
          label: "Delete",
          icon: HEADER_ICONS.trash,
          destructive: true,
          onPress: () => (isSeries ? setScopeAction("delete") : confirmDelete()),
        },
      ]
    : [];

  const states: { label: string; tone: PillTone }[] = [];
  if (display.cancelled) states.push({ label: "Cancelled", tone: "danger" });
  if (display.tentative) states.push({ label: "Tentative", tone: "warning" });
  if (event.visibility === "private") states.push({ label: "Private", tone: "neutral" });
  if (display.free) states.push({ label: "Free", tone: "neutral" });
  if (display.outOfOffice) states.push({ label: "Out of office", tone: "neutral" });

  const place = repeatsRoom(event.location, {
    name: event.roomName,
    location: event.roomLocation,
  })
    ? undefined
    : event.location;
  const { meetingUrl } = event;

  return (
    <Screen
      header={
        <ScreenHeader
          title={display.title}
          titleOnScroll
          actions={[
            comments.action,
            ...(canEdit
              ? [
                  {
                    key: "edit",
                    label: "Edit",
                    icon: HEADER_ICONS.edit,
                    onPress: () => (isSeries ? setScopeAction("edit") : editEvent()),
                  },
                ]
              : []),
          ]}
          menu={[{ items: moreItems }, { items: editItems }, { items: deleteItems }]}
        />
      }
    >
      <ScreenScroll
        gap={0}
        // What another person writes above the reader does not move the page.
        maintainVisibleContentPosition={{ minIndexForVisible: 0 }}
      >
        <View style={styles.sections}>
          <View style={styles.heading}>
            <PageTitle>{display.title}</PageTitle>
            {calendar || category || states.length > 0 ? (
              <View style={styles.pills}>
                {states.map((state) => (
                  <StatusPill key={state.label} {...state} />
                ))}
                {calendar ? <StatusPill label={calendar.label} color={calendar.color} /> : null}
                {category ? <StatusPill label={category.name} color={category.color} /> : null}
              </View>
            ) : null}
            {editNote ? (
              <View style={styles.note}>
                <PencilSimpleSlash size={20} color={T.textDim} />
                <AppText variant="callout" tone="secondary" style={styles.noteText}>
                  {editNote}
                </AppText>
              </View>
            ) : null}
          </View>

          {event.channelId || meetingUrl ? (
            <View style={styles.buttons}>
              {event.channelId ? (
                <Button
                  full
                  icon={VideoCamera}
                  label={liveCall ? "Join live call" : "Join call"}
                  onPress={joinCall}
                />
              ) : null}
              {meetingUrl ? (
                <Button
                  full
                  kind={event.channelId ? "secondary" : "primary"}
                  icon={VideoCamera}
                  label="Open meeting link"
                  onPress={() => void Linking.openURL(meetingUrl)}
                />
              ) : null}
            </View>
          ) : null}

          <ListGroup>
            <ListRow
              icon={Clock}
              title={when}
              titleLines={2}
              subtitle={
                event.isAllDay ? "All day" : `${eventTimeLabel(event)} \u00b7 ${event.duration}`
              }
            />
            {isSeries ? (
              <ListRow
                icon={ArrowsClockwise}
                title={recurrenceLabel(event.recurrence, eventZone(event))}
                titleLines={3}
              />
            ) : null}
          </ListGroup>

          {/* A cancelled event takes no answers. */}
          {ownAnswer && !display.cancelled ? (
            <View>
              <SectionHeader title={ownAnswer === "pending" ? "Are you going?" : "Your answer"} />
              <View style={styles.side}>
                <RsvpControl
                  status={ownAnswer}
                  disabled={updateAttendeeStatus.isPending}
                  onRespond={respond}
                />
              </View>
            </View>
          ) : null}

          {event.roomName || place || event.reminders.length > 0 || canEdit ? (
            <ListGroup>
              {event.roomName ? (
                <ListRow
                  icon={Door}
                  title={event.roomName}
                  meta={event.roomCapacity ? seatsLabel(event.roomCapacity) : undefined}
                  subtitle={event.roomLocation}
                  subtitleLines={2}
                  leadingAlign={event.roomAmenities.length > 0 ? "top" : "center"}
                >
                  {event.roomAmenities.length > 0 ? (
                    <AppText variant="subhead" tone="secondary" numberOfLines={3}>
                      {amenityLine(event.roomAmenities)}
                    </AppText>
                  ) : null}
                </ListRow>
              ) : null}
              {place ? <ListRow icon={MapPin} title={place} titleLines={3} /> : null}
              {event.reminders.length > 0 || canEdit ? (
                <ListRow
                  icon={Bell}
                  title={
                    event.reminders.length > 0
                      ? event.reminders.map(reminderLabel).join(", ")
                      : "No reminders"
                  }
                  titleLines={3}
                  muted={event.reminders.length === 0}
                  chevron={canEdit}
                  accessibilityHint="Changes the reminders"
                  onPress={canEdit ? () => setDraftReminders([...event.reminders]) : undefined}
                />
              ) : null}
            </ListGroup>
          ) : null}
        </View>

        <DescriptionSection
          reading={reading}
          place="calendar"
          onEdit={
            canEdit && !event.detailsHidden
              ? () =>
                  router.push({
                    pathname: "/calendar/description",
                    params: { eventId: id },
                  })
              : undefined
          }
        >
          <View style={[styles.sections, styles.tail]}>
            <Attendees
              attendees={event.attendees}
              organizerId={event.organizerId}
              onInvite={canEdit ? () => setInvitePickerOpen(true) : undefined}
            />

            {event.linkedResources.length > 0 ? (
              <View>
                <SectionHeader title="Linked" count={event.linkedResources.length} />
                <Rows>
                  {event.linkedResources.map((resource) => {
                    const { icon, label, path } = LINKED[resource.type] ?? LINKED.note;
                    return (
                      <ListRow
                        key={resource.id}
                        icon={icon}
                        title={resource.name}
                        subtitle={label}
                        onPress={() => openRoute(`${path}/${resource.id}`)}
                      />
                    );
                  })}
                </Rows>
              </View>
            ) : null}

            {event.tags.length > 0 ? (
              <View>
                <SectionHeader title="Tags" />
                <View style={[styles.side, styles.wrap]}>
                  {event.tags.map((tag) => (
                    <StatusPill key={tag.id} label={tag.name} color={tag.color} />
                  ))}
                </View>
              </View>
            ) : null}

            <View>
              <SectionHeader
                title="Activity"
                collapsed={!activityOpen}
                onToggle={() => setActivityOpen((open) => !open)}
              />
              <EventActivityList eventId={rowId} enabled={activityOpen} />
            </View>
          </View>
        </DescriptionSection>
      </ScreenScroll>

      {comments.sheet}
      {share.sheet}

      <RecurrenceScopeSheet
        visible={scopeAction !== null}
        action={scopeAction ?? "edit"}
        busy={deleteEvent.isPending}
        onClose={() => setScopeAction(null)}
        onSelect={(scope) => {
          setScopeAction(null);
          if (scopeAction === "delete") removeEvent(scope);
          else editEvent(scope);
        }}
      />

      <SubjectPickerSheet
        visible={invitePickerOpen}
        onClose={() => setInvitePickerOpen(false)}
        title="Invite people"
        selectedIds={attendeeIds}
        busy={addAttendees.isPending || removeAttendees.isPending}
        onToggle={toggleAttendee}
      />

      <BottomSheet visible={draftReminders !== null} onClose={() => setDraftReminders(null)}>
        <SheetHeader
          title="Reminders"
          busy={updateEvent.isPending}
          actions={[{ label: "Save", onPress: saveReminders, disabled: updateEvent.isPending }]}
        />
        <View style={styles.reminders}>
          <ReminderChips value={draftReminders ?? []} onChange={setDraftReminders} />
        </View>
      </BottomSheet>
    </Screen>
  );
}

function Attendees({
  attendees,
  organizerId,
  onInvite,
}: {
  attendees: SerializedAttendee[];
  organizerId: string;
  onInvite?: () => void;
}) {
  const [allShown, setAllShown] = useState(false);
  const { byId } = useDirectory(attendees.map((attendee) => attendee.id));
  if (attendees.length === 0 && !onInvite) return null;
  // One row more would take the place of the button that shows it.
  const folded = !allShown && attendees.length > ATTENDEES_SHOWN + 1;
  const shown = folded ? attendees.slice(0, ATTENDEES_SHOWN) : attendees;
  return (
    <View>
      <SectionHeader
        title="Attendees"
        count={attendees.length}
        action={onInvite ? { label: "Invite", onPress: onInvite } : undefined}
      />
      <Rows>
        {shown.map((attendee) => {
          const state = RSVP_STATE[attendee.status] ?? RSVP_STATE.pending;
          return (
            <ListRow
              key={attendee.id}
              leading={
                <Avatar
                  name={attendee.name}
                  avatarUrl={byId.get(attendee.id)?.avatarUrl}
                  size={40}
                />
              }
              title={attendee.name}
              titleAccessory={
                attendee.id === organizerId ? <StatusPill label="Organizer" /> : undefined
              }
              meta={state.label}
              metaTone={state.tone}
            />
          );
        })}
        {folded ? (
          <ListRow title={`Show all ${attendees.length}`} muted onPress={() => setAllShown(true)} />
        ) : null}
      </Rows>
    </View>
  );
}

const styles = StyleSheet.create({
  sections: { gap: SPACE.xxl },
  tail: { marginTop: SPACE.xxl },
  heading: { gap: SPACE.md },
  pills: { flexDirection: "row", flexWrap: "wrap", gap: SPACE.sm, paddingHorizontal: GUTTER },
  note: { flexDirection: "row", alignItems: "center", gap: SPACE.sm, paddingHorizontal: GUTTER },
  noteText: { flex: 1 },
  buttons: { gap: SPACE.sm, paddingHorizontal: GUTTER },
  side: { paddingHorizontal: GUTTER },
  wrap: { flexDirection: "row", flexWrap: "wrap", gap: SPACE.sm },
  reminders: { paddingHorizontal: GUTTER, paddingBottom: SPACE.lg },
});
