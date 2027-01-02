import React from "react";
import { StyleSheet } from "react-native";
import { activityText } from "@features/calendar/eventActivity";
import { useEventActivities } from "@features/calendar/useCalendar";
import { ActivityRow } from "@shared/components/ActivityRow";
import { AppText } from "@shared/components/AppText";
import { PartState } from "@shared/components/PartState";
import { useDirectory } from "@shared/directory/useDirectory";
import { GUTTER, SPACE } from "@theme/tokens";

export function EventActivityList({ eventId, enabled }: { eventId: string; enabled: boolean }) {
  const activities = useEventActivities(eventId, enabled);
  const { byId } = useDirectory((activities.data ?? []).map((activity) => activity.actorId));

  if (!enabled) return null;
  if (!activities.data) return <PartState query={activities} what="Activity" leading="person" />;
  if (activities.data.length === 0) {
    return (
      <AppText variant="callout" tone="secondary" style={styles.empty}>
        No activity yet
      </AppText>
    );
  }

  return activities.data.map((activity) => (
    <ActivityRow
      key={activity.id}
      person={byId.get(activity.actorId)}
      text={activityText(activity)}
      time={activity.timeLabel}
    />
  ));
}

const styles = StyleSheet.create({
  empty: { paddingHorizontal: GUTTER, paddingVertical: SPACE.sm },
});
