import React, { useCallback, useMemo, useState } from "react";
import { Hash } from "phosphor-react-native";
import { router, useNavigation } from "expo-router";
import { StackActions } from "expo-router/react-navigation";
import { Button } from "@shared/components/Button";
import { EmptyState } from "@shared/components/EmptyState";
import { IconTile } from "@shared/components/IconTile";
import { ListRow } from "@shared/components/ListRow";
import { NoMatches } from "@shared/components/NoMatches";
import { Screen } from "@shared/components/Screen";
import { ScreenHeader } from "@shared/components/ScreenHeader";
import { ScreenList } from "@shared/components/ScreenList";
import { usePullRefresh } from "@shared/hooks/usePullRefresh";
import type { SerializedChannel } from "@features/chat/chatSerializer";
import { useBrowseChannels, useChannels } from "@features/chat/useChat";
import { useJoinChannel } from "@features/chat/useChatMutations";

/** Public channels the person is not in yet. */
export function BrowseChannelsScreen() {
  const [query, setQuery] = useState("");
  const navigation = useNavigation();
  const browse = useBrowseChannels(true);
  const { channels, ...own } = useChannels();
  const load = () => Promise.all([browse.refetch(), own.refetch()]);
  const refresh = usePullRefresh(load);
  const { mutate: join, isPending, variables: joiningId } = useJoinChannel();

  const joinedIds = useMemo(() => new Set(channels.map((channel) => channel.id)), [channels]);
  const term = query.trim().toLowerCase();
  const open = useMemo(
    () => (browse.data ?? []).filter((channel) => !joinedIds.has(channel.id)),
    [browse.data, joinedIds],
  );
  const matching = term
    ? open.filter((channel) => channel.displayName.toLowerCase().includes(term))
    : open;

  const joinChannel = useCallback(
    (id: string) =>
      join(id, { onSuccess: () => navigation.dispatch(StackActions.replace("chat/[id]", { id })) }),
    [join, navigation],
  );

  const renderChannel = ({ item }: { item: SerializedChannel }) => {
    const label = `Join ${item.displayName}`;
    const onJoin = () => joinChannel(item.id);
    return (
      <ListRow
        leading={<IconTile icon={Hash} />}
        title={item.displayName}
        subtitle={`${item.memberCount} ${item.memberCount === 1 ? "member" : "members"}`}
        onPress={() => router.push(`/chat/${item.id}`)}
        trailing={
          <Button
            size="small"
            kind="secondary"
            label="Join"
            accessibilityLabel={label}
            busy={isPending && joiningId === item.id}
            disabled={isPending}
            onPress={onJoin}
          />
        }
        spokenActions={isPending ? undefined : [{ label, onPress: onJoin }]}
      />
    );
  };

  return (
    <Screen
      header={
        <ScreenHeader
          title="Browse channels"
          search={{
            mode: "field",
            placeholder: "Search channels",
            value: query,
            onChangeText: setQuery,
          }}
        />
      }
    >
      <ScreenList
        data={matching}
        keyExtractor={(channel) => channel.id}
        renderItem={renderChannel}
        // Without the own channels the list would offer to join them again.
        state={
          browse.isLoadingError || own.isLoadingError
            ? "error"
            : browse.isPending || own.isLoading
              ? "loading"
              : "ready"
        }
        onRetry={load}
        refresh={refresh}
        empty={
          term ? (
            <NoMatches query={query.trim()} />
          ) : (
            <EmptyState
              icon={Hash}
              title="No public channels to join"
              text="You are already in every public channel of this organization."
            />
          )
        }
      />
    </Screen>
  );
}
