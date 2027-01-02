import React, { useMemo, useState } from "react";
import { StyleSheet, View } from "react-native";
import { router } from "expo-router";
import { CheckSquareOffset, Clock, Plus } from "phosphor-react-native";
import { EmptyState } from "@shared/components/EmptyState";
import { ErrorState } from "@shared/components/ErrorState";
import { HEADER_ICONS } from "@shared/components/headerIcons";
import { ListGroup } from "@shared/components/ListGroup";
import { ListRow } from "@shared/components/ListRow";
import { LoadingState } from "@shared/components/LoadingState";
import { Rows } from "@shared/components/Rows";
import { Screen } from "@shared/components/Screen";
import { ScreenHeader } from "@shared/components/ScreenHeader";
import { ScreenScroll } from "@shared/components/ScreenScroll";
import { confirmDestructive } from "@shared/lib/confirmDestructive";
import { SPACE } from "@theme/tokens";
import { DayHeader } from "@features/projects/components/DayHeader";
import { LogTimeSheet } from "@features/projects/components/LogTimeSheet";
import {
  PeriodStatusCard,
  SubmitPeriodButton,
} from "@features/projects/components/PeriodStatusCard";
import { PeriodStepper } from "@features/projects/components/PeriodStepper";
import { TimeEntryRow } from "@features/projects/components/TimeEntryRow";
import { WeekStrip } from "@features/projects/components/WeekStrip";
import {
  WeekTaskPickerSheet,
  type PickedTask,
} from "@features/projects/components/WeekTaskPickerSheet";
import { WeekTotal } from "@features/projects/components/WeekTotal";
import { formatMinutes } from "@features/projects/timeFormatting";
import { type SerializedWorklog } from "@features/projects/timeSerializer";
import {
  dayTotals,
  entriesByDay,
  formatDayLong,
  formatDayRange,
  normalizeWeekStart,
  requirementsFor,
  weekDays,
  weekStartOf,
} from "@features/projects/timeWeek";
import { canSubmit, hasNews, sheetFor } from "@features/projects/timesheetStatus";
import { useMyWeek, useTimePolicy, useTimesheet } from "@features/projects/useMyTime";
import { usePullRefresh } from "@shared/hooks/usePullRefresh";
import { addDaysToKey } from "@shared/lib/days";
import { readState } from "@shared/lib/failedRead";
import { localDayKey } from "@shared/lib/zonedTime";
import { useReviewInbox } from "@features/projects/useTimeReview";
import { useOpenTasks } from "@features/projects/useProjects";
import { useTaskLabels } from "@features/projects/useTaskLabels";
import {
  useCreateWorklog,
  useDeleteWorklog,
  useRecallTimesheet,
  useSubmitTimesheet,
  useUpdateWorklog,
} from "@features/projects/useTimeMutations";

type Sheet =
  | { kind: "pick" }
  | { kind: "log"; task: PickedTask }
  | { kind: "edit"; entry: SerializedWorklog }
  | null;

/** The person's week: a day strip with totals and the chosen day's entries. */
export function MyTimeScreen() {
  const today = localDayKey(new Date());
  const [anchor, setAnchor] = useState(today);
  const [selectedDay, setSelectedDay] = useState(today);
  const [sheet, setSheet] = useState<Sheet>(null);

  const policyQuery = useTimePolicy();
  const policy = policyQuery.data;
  const weekStart = normalizeWeekStart(policy?.weekStart);
  const days = useMemo(() => weekDays(weekStartOf(anchor, weekStart)), [anchor, weekStart]);
  const weekQuery = useMyWeek(days[0], days[6]);
  const refresh = usePullRefresh(weekQuery.refetch);
  const worklogs = useMemo(() => weekQuery.data?.worklogs ?? [], [weekQuery.data]);
  const served = useMemo(() => weekQuery.data?.days ?? [], [weekQuery.data]);
  const internalTasksQuery = useOpenTasks(policy?.internalProjectId ?? undefined);
  const labels = useTaskLabels(worklogs.map((entry) => entry.taskId));
  const internalLabels = useTaskLabels((internalTasksQuery.data ?? []).map((task) => task.id));

  const approvals = policy?.approvalsEnabled === true;
  const firstSheet = useTimesheet(days[0], approvals);
  // A monthly period can change inside the week; weekly periods share the week's bounds.
  const lastSheet = useTimesheet(days[6], approvals && policy?.periodType === "monthly");
  const sheets = useMemo(
    () => (approvals ? [firstSheet.data, lastSheet.data] : []),
    [approvals, firstSheet.data, lastSheet.data],
  );
  // One probe of the inbox decides whether this person reviews anyone.
  const inbox = useReviewInbox(today, { enabled: approvals });
  const reviewRows = inbox.data?.rows ?? [];
  const showApprovals =
    approvals && (reviewRows.length > 0 || inbox.data?.viewerIsTimekeepingAdmin === true);
  const waitingReviews = reviewRows.filter((row) => row.status === "submitted").length;
  const submitTimesheet = useSubmitTimesheet();
  const recallTimesheet = useRecallTimesheet();

  const createWorklog = useCreateWorklog();
  const updateWorklog = useUpdateWorklog();
  const deleteWorklog = useDeleteWorklog();

  const byDay = useMemo(() => entriesByDay(worklogs), [worklogs]);
  const totals = useMemo(() => dayTotals(worklogs, days), [worklogs, days]);
  const requirements = useMemo(() => requirementsFor(days, served), [days, served]);
  const weekTotal = days.reduce((sum, day) => sum + totals[day], 0);
  const weekRequired = days.reduce((sum, day) => sum + requirements[day].required, 0);
  const visibleDay = days.includes(selectedDay) ? selectedDay : days[0];
  const dayEntries = byDay[visibleDay] ?? [];
  const requirement = requirements[visibleDay];
  const isCurrentWeek = days.includes(today);
  const visibleSheet = sheetFor(sheets, visibleDay);
  // The card of the period says why, so the day itself only leaves out what it would refuse.
  const dayLocked = visibleSheet?.locked === true;

  const weekTasks = useMemo(() => {
    const seen = new Map<string, PickedTask>();
    for (const entry of worklogs) {
      if (seen.has(entry.taskId)) continue;
      const label = labels[entry.taskId];
      seen.set(entry.taskId, {
        id: entry.taskId,
        projectId: entry.projectId,
        title: label?.title ?? "Task",
        code: label?.code ?? undefined,
      });
    }
    return [...seen.values()].sort((a, b) => a.title.localeCompare(b.title));
  }, [worklogs, labels]);

  const internalTasks = useMemo(
    () =>
      (internalTasksQuery.data ?? []).map((task) => ({
        id: task.id,
        projectId: task.projectId,
        title: task.title,
        code: internalLabels[task.id]?.code ?? undefined,
      })),
    [internalTasksQuery.data, internalLabels],
  );

  const move = (delta: number) => {
    setAnchor(addDaysToKey(days[0], delta));
    setSelectedDay(addDaysToKey(visibleDay, delta));
  };
  const goToday = () => {
    setAnchor(today);
    setSelectedDay(today);
  };

  const removeEntry = (entry: SerializedWorklog) =>
    confirmDestructive({
      title: "Delete time entry",
      message: `Remove ${formatMinutes(entry.durationMinutes)} logged on ${formatDayLong(entry.workDate)}?`,
      confirmLabel: "Delete entry",
      onConfirm: () => deleteWorklog.mutate({ worklogId: entry.id, projectId: entry.projectId }),
    });

  const editing = sheet?.kind === "edit" ? sheet.entry : null;
  const logging = sheet?.kind === "log" ? sheet.task : null;
  const canLog = policy?.enabled !== false;
  const openApprovals = () => router.push("/projects/approvals");
  const openPicker = () => setSheet({ kind: "pick" });
  const range = formatDayRange(days[0], days[6]);

  const week = (
    <>
      <WeekStrip
        days={days}
        selected={visibleDay}
        today={today}
        totals={totals}
        requirements={requirements}
        onSelect={setSelectedDay}
      />
      <WeekTotal
        minutes={weekTotal}
        required={weekRequired}
        action={
          visibleSheet && canSubmit(visibleSheet) ? (
            <SubmitPeriodButton
              sheet={visibleSheet}
              shownRange={range}
              busy={submitTimesheet.isPending}
              over={visibleSheet.periodEnd < today}
              onSubmit={(comment, reviewerUserId) =>
                submitTimesheet.mutate({ day: visibleSheet.periodStart, comment, reviewerUserId })
              }
            />
          ) : undefined
        }
        testID="week-total"
      />

      {visibleSheet && hasNews(visibleSheet) ? (
        <PeriodStatusCard
          sheet={visibleSheet}
          shownRange={range}
          busy={recallTimesheet.isPending}
          onRecall={() => recallTimesheet.mutate({ day: visibleSheet.periodStart })}
        />
      ) : null}

      {waitingReviews > 0 ? (
        <ListGroup>
          <ListRow
            icon={CheckSquareOffset}
            title="Approvals"
            value={inbox.hasNextPage ? "People waiting" : `${waitingReviews} waiting`}
            chevron
            onPress={openApprovals}
            testID="my-time-approvals"
          />
        </ListGroup>
      ) : null}

      <View>
        <DayHeader
          day={visibleDay}
          minutes={totals[visibleDay]}
          requirement={requirement}
          testID="day-total"
        />
        <Rows>
          {dayEntries.map((entry) => (
            <TimeEntryRow
              key={entry.id}
              entry={entry}
              label={labels[entry.taskId]}
              onPress={dayLocked ? undefined : () => setSheet({ kind: "edit", entry })}
              onDelete={dayLocked ? undefined : () => removeEntry(entry)}
              testID="day-entry"
            />
          ))}
          {dayLocked ? (
            dayEntries.length === 0 ? (
              <ListRow title="Nothing logged" muted />
            ) : null
          ) : canLog ? (
            <ListRow icon={Plus} title="Log time" muted onPress={openPicker} testID="day-add" />
          ) : null}
        </Rows>
      </View>
    </>
  );

  return (
    <Screen
      header={
        <ScreenHeader
          title="My time"
          // People waiting have a row on the page. Without one the page stays within reach here.
          menu={
            showApprovals && waitingReviews === 0
              ? [
                  {
                    items: [
                      {
                        key: "approvals",
                        label: "Approvals",
                        icon: HEADER_ICONS.approvals,
                        onPress: openApprovals,
                      },
                    ],
                  },
                ]
              : undefined
          }
        />
      }
    >
      {policy && !policy.enabled ? (
        <ScreenScroll>
          <EmptyState
            icon={Clock}
            title="Time tracking is off"
            text="An administrator of your organization can turn it on."
          />
        </ScreenScroll>
      ) : (
        <ScreenScroll refresh={refresh}>
          <View style={styles.stepper}>
            <PeriodStepper
              label={range}
              unit="week"
              onPrevious={() => move(-7)}
              onNext={() => move(7)}
              onToday={isCurrentWeek ? undefined : goToday}
              testID="week"
            />
          </View>
          {weekQuery.data ? (
            week
          ) : readState(weekQuery) === "loading" ? (
            <LoadingState leading="none" />
          ) : (
            <ErrorState onRetry={() => void weekQuery.refetch()} />
          )}
        </ScreenScroll>
      )}

      <WeekTaskPickerSheet
        visible={sheet?.kind === "pick"}
        onClose={() => setSheet(null)}
        weekTasks={weekTasks}
        internalTasks={internalTasks}
        onPick={(task) => setSheet({ kind: "log", task })}
      />

      <LogTimeSheet
        visible={logging !== null}
        onClose={() => setSheet(null)}
        taskTitle={logging?.title ?? ""}
        defaultDay={visibleDay}
        saving={createWorklog.isPending}
        onSave={(entry) => {
          if (!logging) return;
          createWorklog.mutate(
            { taskId: logging.id, ...entry },
            { onSuccess: () => setSheet(null) },
          );
        }}
      />

      <LogTimeSheet
        visible={editing !== null}
        onClose={() => setSheet(null)}
        title="Edit time entry"
        taskTitle={editing ? (labels[editing.taskId]?.title ?? "Task") : ""}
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
            { onSuccess: () => setSheet(null) },
          );
        }}
      />
    </Screen>
  );
}

const styles = StyleSheet.create({
  // Sits right under the header and close to the days it moves through.
  stepper: { marginTop: -SPACE.sm, marginBottom: -SPACE.lg },
});
