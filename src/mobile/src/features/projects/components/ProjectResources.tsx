import React, { useMemo } from "react";
import { StyleSheet } from "react-native";
import { UserCircleDashed, Users } from "phosphor-react-native";
import { AppText } from "@shared/components/AppText";
import { Avatar } from "@shared/components/Avatar";
import { EmptyState } from "@shared/components/EmptyState";
import { IconTile } from "@shared/components/IconTile";
import { ListRow } from "@shared/components/ListRow";
import { LoadingState } from "@shared/components/LoadingState";
import { ScreenList } from "@shared/components/ScreenList";
import { useDirectory } from "@shared/directory/useDirectory";
import { SPACE } from "@theme/tokens";
import type { SerializedTask } from "@features/projects/projectsSerializer";
import { UNASSIGNED, buildResourceBuckets } from "@features/projects/resourceBuckets";
import type { ResourceBucket } from "@features/projects/resourceBuckets";
import { formatMinutes } from "@features/projects/timeFormatting";

/** What is too much for this person, in words. */
function warningsFor({ overdue, estimated, spent }: ResourceBucket): string | null {
  const warnings = [
    overdue > 0 ? `${overdue} overdue` : null,
    estimated > 0 && spent > estimated
      ? `${formatMinutes(spent - estimated)} over the estimate`
      : null,
  ].filter(Boolean);
  return warnings.length > 0 ? warnings.join(", ") : null;
}

function timeFor({ estimated, spent }: ResourceBucket): string | undefined {
  if (estimated > 0) return `${formatMinutes(spent)} of ${formatMinutes(estimated)}`;
  return spent > 0 ? `${formatMinutes(spent)} spent` : undefined;
}

/** Work per person of one project, busiest first. */
export function ProjectResources({
  tasks,
  complete,
  failed,
  onRetry,
  controlRow,
}: {
  tasks: SerializedTask[];
  complete: boolean;
  failed: boolean;
  onRetry: () => void;
  controlRow?: React.ReactNode;
}) {
  const buckets = useMemo(() => buildResourceBuckets(tasks), [tasks]);
  const personIds = useMemo(
    () => buckets.map((bucket) => bucket.subjectId).filter((id) => id !== UNASSIGNED),
    [buckets],
  );
  const { byId } = useDirectory(personIds);

  return (
    <ScreenList
      data={buckets}
      keyExtractor={(bucket) => bucket.subjectId}
      controlRow={controlRow}
      contentContainerStyle={controlRow ? undefined : styles.first}
      state={complete ? "ready" : failed ? "error" : "loading"}
      onRetry={onRetry}
      loading={<LoadingState leading="person" />}
      empty={
        <EmptyState
          icon={Users}
          title="No tasks yet"
          text="Work per person shows up here once the project has tasks."
        />
      }
      renderItem={({ item: bucket }) => {
        const subject = byId.get(bucket.subjectId);
        const free = bucket.subjectId === UNASSIGNED;
        const warnings = warningsFor(bucket);
        return (
          <ListRow
            leading={
              free ? (
                <IconTile icon={UserCircleDashed} />
              ) : (
                <Avatar name={subject?.name ?? "?"} avatarUrl={subject?.avatarUrl} size={40} />
              )
            }
            title={free ? "Unassigned" : (subject?.name ?? "Unknown")}
            meta={timeFor(bucket)}
            subtitle={`${bucket.open} open, ${bucket.done} done`}
          >
            {warnings ? (
              <AppText variant="footnote" tone="danger" style={styles.warning}>
                {warnings}
              </AppText>
            ) : null}
          </ListRow>
        );
      }}
    />
  );
}

const styles = StyleSheet.create({
  // The tabs of a project bring this space with them.
  first: { paddingTop: SPACE.sm },
  warning: { marginTop: SPACE.xs },
});
