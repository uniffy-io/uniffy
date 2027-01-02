import React, { useCallback } from "react";
import { Alert, StyleSheet, View } from "react-native";
import * as Clipboard from "expo-clipboard";
import { router, useFocusEffect, useLocalSearchParams } from "expo-router";
import { getServerUrl } from "@core/config/serverUrl";
import { AppText } from "@shared/components/AppText";
import { Avatar } from "@shared/components/Avatar";
import { NotOpened } from "@shared/components/ErrorState";
import { HEADER_ICONS } from "@shared/components/headerIcons";
import { ListGroup } from "@shared/components/ListGroup";
import { ListRow } from "@shared/components/ListRow";
import { referenceLinkItem } from "@shared/components/menuItems";
import { NextPage } from "@shared/components/NextPage";
import { PageTitle } from "@shared/components/PageTitle";
import { Screen } from "@shared/components/Screen";
import { ScreenHeader } from "@shared/components/ScreenHeader";
import { ScreenScroll } from "@shared/components/ScreenScroll";
import { usePullRefresh } from "@shared/hooks/usePullRefresh";
import { sanitizeMentionLabel } from "@shared/mentions/mentionLabel";
import { GUTTER, SPACE } from "@theme/tokens";
import { CallActivity } from "@features/calls/components/CallActivity";
import { formatCallClock, formatCallStart } from "@features/calls/historyFormat";
import { callDuration, type CallHistoryPerson } from "@features/calls/historySerializer";
import { useCallHistory } from "@features/calls/useCallHistory";

const TITLE = "Call summary";

export function CallRecordScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const history = useCallHistory(undefined, id);
  const { refetch } = history;
  const refresh = usePullRefresh(refetch);
  useFocusEffect(
    useCallback(() => {
      void refetch();
    }, [refetch]),
  );
  const record = history.data?.pages[0]?.records[0];
  const people = history.data?.pages.flatMap((page) => page.people) ?? [];

  return (
    <Screen
      header={
        <ScreenHeader
          title={record?.title ?? TITLE}
          titleOnScroll={!!record}
          menu={
            record
              ? [
                  {
                    items: [
                      {
                        key: "conversation",
                        label: "Open conversation",
                        icon: HEADER_ICONS.message,
                        onPress: () => router.push(`/chat/${record.channelId}`),
                      },
                      {
                        key: "link",
                        label: "Copy link",
                        icon: HEADER_ICONS.link,
                        onPress: () => {
                          void Clipboard.setStringAsync(`${getServerUrl()}/calls/${record.id}`);
                          Alert.alert("Copied", "The link is on the clipboard.");
                        },
                      },
                      referenceLinkItem(
                        `[[[${sanitizeMentionLabel(record.title)}|${record.urn}]]]`,
                      ),
                    ],
                  },
                ]
              : undefined
          }
        />
      }
    >
      <ScreenScroll
        // Only a passing failure keeps the last answer. A refused read clears it in the query.
        state={record ? "ready" : history.isPending ? "loading" : "error"}
        error={
          <NotOpened
            what="call"
            error={history.error}
            onRetry={() => void refetch()}
            retrying={history.isFetching}
          />
        }
        refresh={refresh}
      >
        {record ? <PageTitle>{record.title}</PageTitle> : null}
        {record ? (
          <View style={styles.meta}>
            <AppText variant="callout" tone="secondary">
              {formatCallStart(record.startedAt)}
            </AppText>
            <AppText variant="callout" tone="secondary">
              {[
                callDuration(record),
                `${record.participantCount} ${record.participantCount === 1 ? "person" : "people"}`,
                ...(record.attended ? ["you joined"] : []),
                ...(record.outcome ? [`${record.outcome.toLowerCase()} invite`] : []),
              ].join(", ")}
            </AppText>
          </View>
        ) : null}
        <CallActivity people={people} />
        {people.length > 0 ? (
          <ListGroup title="People">
            {people.map((person) => (
              <ListRow
                key={person.userId}
                leading={
                  <Avatar name={person.name} avatarUrl={person.avatarUrl ?? undefined} size={40} />
                }
                title={person.name}
                subtitle={attendance(person)}
              />
            ))}
          </ListGroup>
        ) : null}
        {history.hasNextPage ? (
          <NextPage
            loading={history.isFetchingNextPage}
            onMore={() => void history.fetchNextPage()}
          />
        ) : null}
      </ScreenScroll>
    </Screen>
  );
}

function attendance(person: CallHistoryPerson): string {
  if (!person.joinedAt) return person.outcome || "Invited";
  const joined = `Joined at ${formatCallClock(person.joinedAt)}`;
  return person.outcome && person.outcome !== "Answered"
    ? `${joined}, ${person.outcome.toLowerCase()} invite`
    : joined;
}

const styles = StyleSheet.create({
  // Belongs to the title above, closer than the space between groups.
  meta: { paddingHorizontal: GUTTER, marginTop: -SPACE.lg, gap: SPACE.xxs },
});
