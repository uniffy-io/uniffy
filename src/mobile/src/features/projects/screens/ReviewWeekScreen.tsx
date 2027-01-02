import React, { useCallback, useMemo, useRef, useState } from "react";
import { Alert, ScrollView, StyleSheet, View } from "react-native";
import { useLocalSearchParams } from "expo-router";
import { Check, Clock, HourglassHigh, X } from "phosphor-react-native";
import { useAuth } from "@core/providers/AuthContext";
import { AppText } from "@shared/components/AppText";
import { Avatar } from "@shared/components/Avatar";
import { BottomSheet } from "@shared/components/BottomSheet";
import { Button } from "@shared/components/Button";
import { EmptyState } from "@shared/components/EmptyState";
import { ErrorState } from "@shared/components/ErrorState";
import { ListGroup } from "@shared/components/ListGroup";
import { ListRow } from "@shared/components/ListRow";
import { LoadingState } from "@shared/components/LoadingState";
import { Rows } from "@shared/components/Rows";
import { Screen } from "@shared/components/Screen";
import { ScreenHeader } from "@shared/components/ScreenHeader";
import { ScreenScroll } from "@shared/components/ScreenScroll";
import { SheetHeader } from "@shared/components/SheetHeader";
import { SheetScroll } from "@shared/components/SheetScroll";
import { TextField } from "@shared/components/TextField";
import { useDirectory } from "@shared/directory/useDirectory";
import { GUTTER, SPACE } from "@theme/tokens";
import { DayHeader } from "@features/projects/components/DayHeader";
import { PeriodStepper } from "@features/projects/components/PeriodStepper";
import { SheetStatusChip } from "@features/projects/components/SheetStatusChip";
import { TimeEntryRow } from "@features/projects/components/TimeEntryRow";
import { WeekTotal } from "@features/projects/components/WeekTotal";
import { formatMinutes } from "@features/projects/timeFormatting";
import { graceLeft, periodLabel, shortDate, statusLook } from "@features/projects/timesheetStatus";
import {
  dayTotals,
  entriesByDay,
  formatDayRange,
  normalizeWeekStart,
  requirementsFor,
  weekDays,
  weekStartOf,
} from "@features/projects/timeWeek";
import { useMyWeek, useTimePolicy, useTimesheet } from "@features/projects/useMyTime";
import { usePullRefresh } from "@shared/hooks/usePullRefresh";
import { addDaysToKey } from "@shared/lib/days";
import { readState } from "@shared/lib/failedRead";
import { localDayKey } from "@shared/lib/zonedTime";
import { useTaskLabels } from "@features/projects/useTaskLabels";
import {
  useApproveTimesheet,
  useGrantGrace,
  useRejectTimesheet,
} from "@features/projects/useTimeReview";

const GRACE_HOURS = 24;
// The keyboard lifts the sheet over a few frames; scrolling before it settles lands short.
const KEYBOARD_SETTLE_MS = 250;

/** Asks for the reason a rejected sheet carries back to its person. */
function RejectSheet({
  visible,
  busy,
  onClose,
  onReject,
}: {
  visible: boolean;
  busy: boolean;
  onClose: () => void;
  onReject: (reason: string) => void;
}) {
  const scroll = useRef<ScrollView>(null);
  const [reason, setReason] = useState("");
  const [open, setOpen] = useState(false);
  if (visible && !open) {
    setOpen(true);
    setReason("");
  }
  if (!visible && open) setOpen(false);
  const trimmed = reason.trim();

  return (
    <BottomSheet visible={visible} onClose={onClose}>
      <SheetHeader
        title="Reject timesheet"
        subtitle="They will see your reason on their week."
        busy={busy}
        actions={[
          {
            label: "Reject",
            onPress: () => trimmed && onReject(trimmed),
            disabled: busy || !trimmed,
          },
        ]}
      />
      <SheetScroll ref={scroll} style={styles.sheetScroll} contentContainerStyle={styles.sheetBody}>
        <TextField
          label="Reason"
          value={reason}
          onChangeText={setReason}
          onFocus={() =>
            setTimeout(() => scroll.current?.scrollToEnd({ animated: true }), KEYBOARD_SETTLE_MS)
          }
          placeholder="What needs to change"
          multiline
          autoFocus
          testID="reject-reason"
        />
      </SheetScroll>
    </BottomSheet>
  );
}

/** One person's week as their reviewer sees it: read-only entries and the review actions. */
export function ReviewWeekScreen() {
  const { user } = useAuth();
  const params = useLocalSearchParams<{ userId: string; day?: string }>();
  const userId = params.userId;
  const today = localDayKey(new Date());
  const [anchor, setAnchor] = useState(params.day || today);
  const [rejectOpen, setRejectOpen] = useState(false);

  const policyQuery = useTimePolicy();
  const policy = policyQuery.data;
  const weekStart = normalizeWeekStart(policy?.weekStart);
  const days = useMemo(() => weekDays(weekStartOf(anchor, weekStart)), [anchor, weekStart]);
  const weekQuery = useMyWeek(days[0], days[6], userId);
  const sheetQuery = useTimesheet(days[0], policy?.approvalsEnabled === true, userId);
  const sheet = sheetQuery.data;
  const sentTo = sheet?.submittedToUserId;
  const { byId } = useDirectory(sentTo ? [userId, sentTo] : [userId]);
  const worklogs = useMemo(() => weekQuery.data?.worklogs ?? [], [weekQuery.data]);
  const served = useMemo(() => weekQuery.data?.days ?? [], [weekQuery.data]);
  const labels = useTaskLabels(worklogs.map((entry) => entry.taskId));

  const approve = useApproveTimesheet();
  const reject = useRejectTimesheet();
  const grace = useGrantGrace();
  const busy = approve.isPending || reject.isPending || grace.isPending;

  const byDay = useMemo(() => entriesByDay(worklogs), [worklogs]);
  const totals = useMemo(() => dayTotals(worklogs, days), [worklogs, days]);
  const requirements = useMemo(() => requirementsFor(days, served), [days, served]);
  const weekTotal = days.reduce((sum, day) => sum + totals[day], 0);
  const weekRequired = days.reduce((sum, day) => sum + requirements[day].required, 0);

  const person = byId.get(userId);
  const name = person?.name ?? "Member";
  const canReview = sheet?.canReview === true && !sheet.periodClosed;
  const pending = canReview && sheet?.status === "submitted";
  const look = sheet ? statusLook(sheet.status, sheet.locked, sheet.periodClosed) : null;
  const graceFor = sheet ? graceLeft(sheet) : null;

  const confirmApprove = () => {
    if (!sheet) return;
    Alert.alert(
      "Approve timesheet",
      `Approve ${formatMinutes(sheet.totalMinutes)} for ${periodLabel(sheet)}?`,
      [
        { text: "Cancel", style: "cancel" },
        { text: "Approve", onPress: () => approve.mutate({ timesheetId: sheet.id }) },
      ],
    );
  };

  const confirmGrace = () => {
    if (!sheet) return;
    Alert.alert(
      "Grant grace",
      `Let ${name} edit ${periodLabel(sheet)} for the next ${GRACE_HOURS} hours?`,
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Grant",
          onPress: () => grace.mutate({ userId, day: sheet.periodStart, hours: GRACE_HOURS }),
        },
      ],
    );
  };

  const { refetch: refetchWeek } = weekQuery;
  const { refetch: refetchSheet } = sheetQuery;
  const refresh = usePullRefresh(
    useCallback(
      // The sheet of someone without approvals was never asked for.
      () => (sheet ? Promise.all([refetchWeek(), refetchSheet()]) : refetchWeek()),
      [sheet, refetchWeek, refetchSheet],
    ),
  );

  const shownDays = days.filter(
    (day) => (byDay[day]?.length ?? 0) > 0 || requirements[day].required > 0,
  );
  const range = formatDayRange(days[0], days[6]);
  const sentLine =
    sheet?.status === "submitted" && sheet.submittedAt
      ? `Sent ${shortDate(sheet.submittedAt)} ${
          sentTo
            ? sentTo === user?.id
              ? "to you"
              : `to ${byId.get(sentTo)?.name ?? "another reviewer"}`
            : "to every reviewer"
        }`
      : null;

  const review =
    sheet && look ? (
      <ListGroup testID="review-sheet">
        <View style={styles.sheet}>
          <View style={styles.sheetHead}>
            <SheetStatusChip
              label={look.label}
              tone={look.tone}
              status={sheet.status}
              locked={sheet.locked}
              periodClosed={sheet.periodClosed}
              testID="review-status"
            />
            <AppText variant="footnote" tone="secondary" numberOfLines={1} style={styles.sentLine}>
              {sentLine ?? (periodLabel(sheet) === range ? "" : periodLabel(sheet))}
            </AppText>
          </View>
          {sheet.submitComment ? (
            <AppText testID="review-submit-note">{sheet.submitComment}</AppText>
          ) : null}
          {sheet.reviewComment ? (
            <AppText variant="subhead" tone="secondary" testID="review-comment">
              Review: {sheet.reviewComment}
            </AppText>
          ) : null}
          {graceFor ? (
            <AppText variant="subhead" tone="secondary">
              Open for edits {graceFor}.
            </AppText>
          ) : null}
          {pending ? (
            <View style={styles.actions}>
              <Button
                full
                kind="secondary"
                label="Reject"
                icon={X}
                onPress={() => setRejectOpen(true)}
                disabled={busy}
                style={styles.action}
                testID="review-reject"
              />
              <Button
                full
                label="Approve"
                icon={Check}
                onPress={confirmApprove}
                busy={busy}
                style={styles.action}
                testID="review-approve"
              />
            </View>
          ) : null}
        </View>
        {canReview ? (
          <ListRow
            icon={HourglassHigh}
            title={`Allow edits for ${GRACE_HOURS} hours`}
            disabled={busy}
            onPress={confirmGrace}
            testID="review-grace"
          />
        ) : null}
      </ListGroup>
    ) : null;

  return (
    <Screen
      header={
        <ScreenHeader
          variant="identity"
          title={name}
          subtitle={look?.label}
          identity={{
            avatar: <Avatar name={name} avatarUrl={person?.avatarUrl} size={36} />,
            accessibilityLabel: `Week of ${name}`,
          }}
        />
      }
    >
      <ScreenScroll refresh={refresh}>
        <View style={styles.stepper}>
          <PeriodStepper
            label={range}
            unit="week"
            onPrevious={() => setAnchor(addDaysToKey(days[0], -7))}
            onNext={() => setAnchor(addDaysToKey(days[0], 7))}
            onToday={days.includes(today) ? undefined : () => setAnchor(today)}
            testID="review"
          />
        </View>
        {weekQuery.data ? (
          <>
            <WeekTotal minutes={weekTotal} required={weekRequired} testID="review-total" />
            {review}
            {shownDays.length === 0 ? (
              <EmptyState
                icon={Clock}
                title="Nothing logged"
                text={`${name} has no time entries this week.`}
              />
            ) : (
              shownDays.map((day) => {
                const entries = byDay[day] ?? [];
                return (
                  <View key={day} testID="review-day">
                    <DayHeader day={day} minutes={totals[day]} requirement={requirements[day]} />
                    <Rows>
                      {entries.length === 0 ? <ListRow title="Nothing logged" muted /> : null}
                      {entries.map((entry) => (
                        <TimeEntryRow
                          key={entry.id}
                          entry={entry}
                          label={labels[entry.taskId]}
                          testID="review-entry"
                        />
                      ))}
                    </Rows>
                  </View>
                );
              })
            )}
          </>
        ) : readState(weekQuery) === "loading" ? (
          <LoadingState leading="none" />
        ) : (
          <ErrorState onRetry={() => void weekQuery.refetch()} />
        )}
      </ScreenScroll>

      <RejectSheet
        visible={rejectOpen}
        busy={reject.isPending}
        onClose={() => setRejectOpen(false)}
        onReject={(comment) => {
          if (!sheet) return;
          reject.mutate(
            { timesheetId: sheet.id, comment },
            { onSuccess: () => setRejectOpen(false) },
          );
        }}
      />
    </Screen>
  );
}

const styles = StyleSheet.create({
  // Sits right under the header and close to the total it moves through.
  stepper: { marginTop: -SPACE.sm, marginBottom: -SPACE.lg },
  sheet: { gap: SPACE.md, padding: GUTTER },
  sheetHead: { flexDirection: "row", alignItems: "center", gap: SPACE.sm },
  sentLine: { flex: 1 },
  actions: { flexDirection: "row", gap: SPACE.md },
  action: { flex: 1 },
  sheetScroll: { flexShrink: 1 },
  sheetBody: { paddingHorizontal: GUTTER, paddingTop: SPACE.xs, paddingBottom: SPACE.lg },
});
