import React, { useMemo, useState } from "react";
import { StyleSheet, View } from "react-native";
import { router, useLocalSearchParams } from "expo-router";
import { CheckSquareOffset } from "phosphor-react-native";
import { useAuth } from "@core/providers/AuthContext";
import { AppText } from "@shared/components/AppText";
import { Avatar } from "@shared/components/Avatar";
import { EmptyState } from "@shared/components/EmptyState";
import { filterAction } from "@shared/components/menuItems";
import { ListRow } from "@shared/components/ListRow";
import { NextPage } from "@shared/components/NextPage";
import { NoMatches } from "@shared/components/NoMatches";
import { Screen } from "@shared/components/Screen";
import { ScreenHeader } from "@shared/components/ScreenHeader";
import { ScreenList } from "@shared/components/ScreenList";
import { useDirectory } from "@shared/directory/useDirectory";
import { useDebouncedValue } from "@shared/hooks/useDebouncedValue";
import { SPACE } from "@theme/tokens";
import { ListNote } from "@features/projects/components/ListNote";
import { PeriodStepper } from "@features/projects/components/PeriodStepper";
import { SheetStatusChip } from "@features/projects/components/SheetStatusChip";
import { formatMinutes } from "@features/projects/timeFormatting";
import type { SerializedTimesheetStatus } from "@features/projects/timeSerializer";
import { statusLook } from "@features/projects/timesheetStatus";
import { formatDayLong, formatDayRange } from "@features/projects/timeWeek";
import { usePullRefresh } from "@shared/hooks/usePullRefresh";
import { addDaysToKey } from "@shared/lib/days";
import { readState } from "@shared/lib/failedRead";
import { localDayKey } from "@shared/lib/zonedTime";
import { useReviewInbox } from "@features/projects/useTimeReview";

const SEARCH_DEBOUNCE_MS = 250;

type Filter = "all" | SerializedTimesheetStatus;

const FILTERS: { value: Filter; label: string }[] = [
  { value: "all", label: "All" },
  { value: "submitted", label: "Submitted" },
  { value: "open", label: "Open" },
  { value: "approved", label: "Approved" },
  { value: "rejected", label: "Rejected" },
];

/** Everyone the person reviews for one period, with where each sheet stands. */
export function ApprovalsScreen() {
  const { user } = useAuth();
  const params = useLocalSearchParams<{ period?: string }>();
  const today = localDayKey(new Date());
  const [day, setDay] = useState(params.period || today);
  const [filter, setFilter] = useState<Filter>("all");
  const [query, setQuery] = useState("");
  const debounced = useDebouncedValue(query, SEARCH_DEBOUNCE_MS);
  const inbox = useReviewInbox(day, {
    status: filter === "all" ? undefined : filter,
    query: debounced,
  });
  const data = inbox.data;
  const isCurrent = data ? data.periodStart <= today && today <= data.periodEnd : true;
  // The people in the rows and whoever their sheets were sent to.
  const personIds = useMemo(
    () =>
      (data?.rows ?? []).flatMap(({ userId, sheet }) =>
        sheet?.submittedToUserId ? [userId, sheet.submittedToUserId] : [userId],
      ),
    [data?.rows],
  );
  const { byId } = useDirectory(personIds);

  const rows = useMemo(
    () =>
      [...(data?.rows ?? [])].sort((a, b) =>
        (byId.get(a.userId)?.name ?? "").localeCompare(byId.get(b.userId)?.name ?? ""),
      ),
    [data?.rows, byId],
  );
  const waiting = rows.filter((row) => row.status === "submitted").length;

  const refresh = usePullRefresh(inbox.refetch);
  const narrowed = filter !== "all" || query.trim().length > 0;

  const summary = [
    inbox.hasNextPage
      ? `${waiting} waiting among the loaded people`
      : waiting > 0
        ? `${waiting} waiting for review`
        : "Nothing waiting",
    data?.periodClosed ? "period closed" : null,
  ]
    .filter(Boolean)
    .join(", ");

  return (
    <Screen
      header={
        <ScreenHeader
          title="Approvals"
          search={{
            mode: "button",
            placeholder: "Search people",
            value: query,
            onChangeText: setQuery,
          }}
          actions={[
            filterAction(filter === "all" ? 0 : 1, {
              menu: [
                {
                  title: "Show",
                  items: FILTERS.map((option) => ({
                    key: option.value,
                    label: option.label,
                    selected: option.value === filter,
                    onPress: () => setFilter(option.value),
                  })),
                },
              ],
            }),
          ]}
        />
      }
    >
      <ScreenList
        data={rows}
        keyExtractor={(row) => row.userId}
        controlRow={
          <>
            <PeriodStepper
              label={data ? formatDayRange(data.periodStart, data.periodEnd) : formatDayLong(day)}
              unit="period"
              onPrevious={() => data && setDay(addDaysToKey(data.periodStart, -1))}
              onNext={() => data && setDay(addDaysToKey(data.periodEnd, 1))}
              onToday={isCurrent ? undefined : () => setDay(today)}
              disabled={!data}
              testID="approvals"
            />
            {rows.length > 0 ? <ListNote text={summary} testID="approvals-waiting" /> : null}
          </>
        }
        state={readState(inbox)}
        onRetry={() => void inbox.refetch()}
        refresh={refresh}
        empty={
          narrowed ? (
            <NoMatches
              text="Try another name, or show everybody again."
              action={{
                label: "Show all",
                onPress: () => {
                  setFilter("all");
                  setQuery("");
                },
              }}
            />
          ) : (
            <EmptyState
              icon={CheckSquareOffset}
              title="Nobody to review"
              text="People whose time you approve show up here."
            />
          )
        }
        ListFooterComponent={
          inbox.hasNextPage ? (
            <NextPage
              loading={inbox.isFetchingNextPage}
              onMore={() => {
                if (!inbox.isFetching) void inbox.fetchNextPage();
              }}
              testID="approvals-load-more"
            />
          ) : null
        }
        renderItem={({ item: row }) => {
          const person = byId.get(row.userId);
          const name = person?.name ?? "Member";
          const look = statusLook(
            row.status,
            row.sheet?.locked ?? false,
            row.sheet?.periodClosed ?? false,
          );
          const sentTo = row.status === "submitted" ? row.sheet?.submittedToUserId : null;
          return (
            <ListRow
              leading={<Avatar name={name} avatarUrl={person?.avatarUrl} size={40} />}
              title={name}
              meta={
                row.requiredMinutes > 0
                  ? `${formatMinutes(row.periodMinutes)} of ${formatMinutes(row.requiredMinutes)}`
                  : formatMinutes(row.periodMinutes)
              }
              density="two"
              chevron
              onPress={() =>
                router.push({
                  pathname: "/projects/review/[userId]",
                  params: { userId: row.userId, day: data?.periodStart ?? day },
                })
              }
              accessibilityLabel={`${name}, ${look.label}`}
              testID="approvals-row"
            >
              <View style={styles.state}>
                <SheetStatusChip
                  label={look.label}
                  tone={look.tone}
                  status={row.status}
                  locked={row.sheet?.locked}
                  periodClosed={row.sheet?.periodClosed}
                />
                {sentTo ? (
                  <AppText
                    variant="footnote"
                    tone="secondary"
                    numberOfLines={1}
                    style={styles.sentTo}
                  >
                    {sentTo === user?.id
                      ? "to you"
                      : `to ${byId.get(sentTo)?.name ?? "another reviewer"}`}
                  </AppText>
                ) : null}
              </View>
            </ListRow>
          );
        }}
      />
    </Screen>
  );
}

const styles = StyleSheet.create({
  state: { flexDirection: "row", alignItems: "center", gap: SPACE.sm, marginTop: SPACE.xs },
  sentTo: { flexShrink: 1 },
});
