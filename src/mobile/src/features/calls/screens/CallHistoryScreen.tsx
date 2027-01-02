import React, { useCallback } from "react";
import { router, useFocusEffect, useLocalSearchParams } from "expo-router";
import { Phone, PhoneIncoming, PhoneOutgoing, PhoneX } from "phosphor-react-native";
import { EmptyState } from "@shared/components/EmptyState";
import { ListRow } from "@shared/components/ListRow";
import { LoadingState } from "@shared/components/LoadingState";
import { NextPage } from "@shared/components/NextPage";
import { Screen } from "@shared/components/Screen";
import { ScreenHeader } from "@shared/components/ScreenHeader";
import { ScreenList } from "@shared/components/ScreenList";
import { usePullRefresh } from "@shared/hooks/usePullRefresh";
import { useTheme } from "@shared/hooks/useTheme";
import { readState } from "@shared/lib/failedRead";
import { useAuth } from "@core/providers/AuthContext";
import { formatCallClock, formatCallDay } from "@features/calls/historyFormat";
import { callDuration, type CallHistoryRecord } from "@features/calls/historySerializer";
import { useCallHistory } from "@features/calls/useCallHistory";
import { useChannels } from "@features/chat/useChat";

export function CallHistoryScreen() {
  const { user } = useAuth();
  const { channelId } = useLocalSearchParams<{ channelId?: string }>();
  const { channels } = useChannels();
  const history = useCallHistory(channelId);
  const { refetch, hasNextPage, isFetchingNextPage, fetchNextPage } = history;
  useFocusEffect(
    useCallback(() => {
      void refetch();
    }, [refetch]),
  );

  const refresh = usePullRefresh(refetch);
  const channelName = channels.find((channel) => channel.id === channelId)?.displayName;

  return (
    <Screen
      header={
        <ScreenHeader
          title="Call history"
          subtitle={channelId ? (channelName ?? "This conversation") : undefined}
        />
      }
    >
      <ScreenList
        data={history.data?.pages.flatMap((page) => page.records) ?? []}
        keyExtractor={(record) => record.id}
        renderItem={({ item }) => (
          <CallHistoryRow record={item} outgoing={item.initiatorUserId === user?.id} />
        )}
        state={readState(history)}
        loading={<LoadingState leading="tile" />}
        onRetry={() => void refetch()}
        refresh={refresh}
        onEndReached={() => {
          if (hasNextPage && !isFetchingNextPage) void fetchNextPage();
        }}
        onEndReachedThreshold={0.4}
        empty={
          <EmptyState
            icon={Phone}
            title="No calls yet"
            text="Calls you start, join or receive show up here."
          />
        }
        ListFooterComponent={
          <NextPage
            loading={isFetchingNextPage}
            failed={history.isFetchNextPageError}
            onRetry={() => void fetchNextPage()}
          />
        }
      />
    </Screen>
  );
}

function CallHistoryRow({ record, outgoing }: { record: CallHistoryRecord; outgoing: boolean }) {
  const T = useTheme();
  const missed = record.outcome === "Missed" || record.outcome === "Declined";
  const live = !record.endedAt;
  const Icon = missed ? PhoneX : outgoing ? PhoneOutgoing : PhoneIncoming;
  const people = `${record.participantCount} ${record.participantCount === 1 ? "person" : "people"}`;
  const day = formatCallDay(record.startedAt);
  const facts = [
    formatCallClock(record.startedAt),
    missed ? record.outcome : live ? "Live now" : callDuration(record),
    people,
  ].join(", ");
  return (
    <ListRow
      leading={
        <Icon size={24} color={missed ? T.red : live ? T.green : T.textDim} weight="regular" />
      }
      title={record.title}
      subtitle={facts}
      meta={day}
      onPress={() => router.push(`/calls/${record.id}`)}
      accessibilityLabel={`${missed ? "" : outgoing ? "Outgoing call, " : "Incoming call, "}${record.title}, ${day}, ${facts}`}
      accessibilityHint="Opens the call summary"
    />
  );
}
