import React, { useMemo } from "react";
import { View } from "react-native";
import { ActivityRow } from "@shared/components/ActivityRow";
import { PartState } from "@shared/components/PartState";
import { SectionHeader } from "@shared/components/SectionHeader";
import { useDirectory } from "@shared/directory/useDirectory";
import { formatRelativeTime } from "@shared/lib/dateFormatting";
import { activityPersonIds, describeActivity } from "@features/projects/activityText";
import type { ActivityLookups } from "@features/projects/activityText";
import { useTaskActivities } from "@features/projects/useProjects";

/** Who changed what on the task, newest first. */
export function TaskActivity({
  taskId,
  lookups,
}: {
  taskId: string;
  lookups: Omit<ActivityLookups, "personName">;
}) {
  const activitiesQuery = useTaskActivities(taskId);
  const activities = useMemo(() => activitiesQuery.data ?? [], [activitiesQuery.data]);
  const personIds = useMemo(() => activityPersonIds(activities), [activities]);
  const { byId } = useDirectory(personIds);

  if (!activitiesQuery.data) return <PartState query={activitiesQuery} what="Activity" quiet />;
  if (activities.length === 0) return null;
  const look: ActivityLookups = { ...lookups, personName: (id) => byId.get(id)?.name };

  return (
    <View>
      <SectionHeader title="Activity" />
      {activities.map((activity) => {
        const actor = byId.get(activity.actorId);
        const { headline, detail } = describeActivity(activity, look);
        return (
          <ActivityRow
            key={activity.id}
            person={actor}
            who={
              activity.agentId
                ? `${activity.agentName ?? "An agent"} for ${actor?.name ?? "someone"}`
                : undefined
            }
            text={headline}
            detail={detail}
            time={formatRelativeTime(activity.timestamp)}
          />
        );
      })}
    </View>
  );
}
