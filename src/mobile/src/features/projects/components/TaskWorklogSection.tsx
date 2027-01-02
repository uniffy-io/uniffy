import React, { useState } from "react";
import { Plus } from "phosphor-react-native";
import { useAuth } from "@core/providers/AuthContext";
import { AppText } from "@shared/components/AppText";
import { Avatar } from "@shared/components/Avatar";
import { ListGroup } from "@shared/components/ListGroup";
import { ListRow } from "@shared/components/ListRow";
import { PartState } from "@shared/components/PartState";
import { RetryLine } from "@shared/components/RetryLine";
import { useDirectory } from "@shared/directory/useDirectory";
import { confirmDestructive } from "@shared/lib/confirmDestructive";
import { zonedParts } from "@shared/lib/zonedTime";
import { DeleteButton } from "@features/projects/components/DeleteButton";
import { LogTimeSheet } from "@features/projects/components/LogTimeSheet";
import { endOf, wallOf } from "@features/projects/timeClock";
import { formatMinutes } from "@features/projects/timeFormatting";
import type { SerializedWorklog } from "@features/projects/timeSerializer";
import { formatDayLong } from "@features/projects/timeWeek";
import { useTaskWorklogs } from "@features/projects/useMyTime";
import {
  useCreateWorklog,
  useDeleteWorklog,
  useUpdateWorklog,
} from "@features/projects/useTimeMutations";

const COLLAPSED_ROWS = 5;

function whenOf(entry: SerializedWorklog): string {
  const day = formatDayLong(entry.workDate);
  if (!entry.startedAt) return day;
  const parts = zonedParts(new Date(entry.startedAt));
  const start = wallOf(parts.hour * 60 + parts.minute);
  return `${day}, ${start} to ${endOf(start, entry.durationMinutes)}`;
}

/**
 * How much time went into the task and who logged it; the person's own entries can be changed from
 * here. Time spent is the sum of the entries, never typed.
 */
export function TaskWorklogSection({
  taskId,
  taskTitle,
  spentMinutes,
  estimatedMinutes,
}: {
  taskId: string;
  taskTitle: string;
  spentMinutes: number | undefined;
  estimatedMinutes: number | undefined;
}) {
  const { user } = useAuth();
  const worklogs = useTaskWorklogs(taskId);
  const createWorklog = useCreateWorklog();
  const updateWorklog = useUpdateWorklog();
  const deleteWorklog = useDeleteWorklog();
  const [logging, setLogging] = useState(false);
  const [editing, setEditing] = useState<SerializedWorklog | null>(null);
  const [expanded, setExpanded] = useState(false);

  const entries = worklogs.data ?? [];
  const shown = expanded ? entries : entries.slice(0, COLLAPSED_ROWS);
  const { byId } = useDirectory(shown.map((entry) => entry.userId));

  const over = !!estimatedMinutes && !!spentMinutes ? spentMinutes - estimatedMinutes : 0;

  const remove = (entry: SerializedWorklog) =>
    confirmDestructive({
      title: "Delete time entry",
      message: `Remove ${formatMinutes(entry.durationMinutes)} logged on ${formatDayLong(entry.workDate)}?`,
      confirmLabel: "Delete entry",
      onConfirm: () => deleteWorklog.mutate({ worklogId: entry.id, projectId: entry.projectId }),
    });

  return (
    <>
      <ListGroup title="Time" testID="task-worklogs">
        <ListRow
          title="Time spent"
          value={
            spentMinutes || estimatedMinutes
              ? `${formatMinutes(spentMinutes ?? 0)}${
                  estimatedMinutes ? ` of ${formatMinutes(estimatedMinutes)}` : ""
                }`
              : "None yet"
          }
        >
          {over > 0 ? (
            <AppText variant="footnote" tone="danger">
              {`${formatMinutes(over)} over the estimate`}
            </AppText>
          ) : null}
        </ListRow>
        {shown.map((entry) => {
          const mine = entry.userId === user?.id;
          const person = byId.get(entry.userId);
          const name = person?.name ?? "Someone";
          const minutes = formatMinutes(entry.durationMinutes);
          const deletion = mine
            ? { label: "Delete entry", onPress: () => remove(entry) }
            : undefined;
          return (
            <ListRow
              key={entry.id}
              leading={<Avatar name={name} avatarUrl={person?.avatarUrl} size={40} />}
              title={name}
              meta={minutes}
              subtitle={whenOf(entry)}
              onPress={mine ? () => setEditing(entry) : undefined}
              accessibilityLabel={`${minutes} by ${name} on ${formatDayLong(entry.workDate)}`}
              spokenActions={deletion && [deletion]}
              trailing={
                deletion ? <DeleteButton {...deletion} testID="task-worklog-delete" /> : undefined
              }
              testID="task-worklog"
            >
              {entry.description ? (
                <AppText variant="subhead" numberOfLines={2}>
                  {entry.description}
                </AppText>
              ) : null}
            </ListRow>
          );
        })}
        {entries.length > COLLAPSED_ROWS ? (
          <ListRow
            title={expanded ? "Show less" : `Show all ${entries.length}`}
            muted
            onPress={() => setExpanded((value) => !value)}
            testID="task-worklogs-more"
          />
        ) : null}
        {(expanded || entries.length <= COLLAPSED_ROWS) && worklogs.hasNextPage ? (
          <ListRow
            title={worklogs.isFetchingNextPage ? "Loading" : "Show more"}
            muted
            disabled={worklogs.isFetching}
            onPress={() => void worklogs.fetchNextPage()}
            testID="task-worklogs-load-more"
          />
        ) : null}
        {!worklogs.data ? (
          <PartState query={worklogs} what="Entries" quiet />
        ) : worklogs.isError ? (
          <RetryLine
            text="Entries could not be loaded"
            onRetry={() => void worklogs.refetch()}
            testID="task-worklogs-retry"
          />
        ) : null}
        <ListRow
          icon={Plus}
          title="Log time"
          onPress={() => setLogging(true)}
          testID="log-time-open"
        />
      </ListGroup>

      <LogTimeSheet
        visible={logging}
        onClose={() => setLogging(false)}
        taskTitle={taskTitle}
        saving={createWorklog.isPending}
        onSave={(entry) =>
          createWorklog.mutate({ taskId, ...entry }, { onSuccess: () => setLogging(false) })
        }
      />
      <LogTimeSheet
        visible={editing !== null}
        onClose={() => setEditing(null)}
        title="Edit time entry"
        taskTitle={taskTitle}
        initial={
          editing
            ? {
                workDate: editing.workDate,
                durationMinutes: editing.durationMinutes,
                description: editing.description,
                startedAt: editing.startedAt,
              }
            : undefined
        }
        saving={updateWorklog.isPending}
        onSave={(entry) => {
          if (!editing) return;
          updateWorklog.mutate(
            { worklogId: editing.id, ...entry },
            { onSuccess: () => setEditing(null) },
          );
        }}
      />
    </>
  );
}
