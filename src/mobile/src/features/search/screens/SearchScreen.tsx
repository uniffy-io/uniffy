import React, { useMemo, useState } from "react";
import { Keyboard, StyleSheet } from "react-native";
import { router, useLocalSearchParams } from "expo-router";
import { BookmarkSimple, ClockCounterClockwise, MagnifyingGlass } from "phosphor-react-native";
import { SearchResultType } from "@uniffy/proto/search/v1/search_pb";
import { useAuth } from "@core/providers/AuthContext";
import { useStartAgentChat } from "@features/agents/useAgents";
import { useCreateDm } from "@features/chat/useChatMutations";
import { SearchFilterSheet } from "@features/search/components/SearchFilterSheet";
import { useRecentItems } from "@features/search/recentItems";
import { forgetSearches, rememberSearch, useRecentSearches } from "@features/search/recentSearches";
import { NO_FILTERS, filterCount, filterLine } from "@features/search/searchFilters";
import { resultIcon } from "@features/search/searchResult";
import type { SerializedSearchResult } from "@features/search/searchSerializer";
import { useResultLine } from "@features/search/useResultLine";
import { useContentSearch, useResultBookmarks } from "@features/search/useContentSearch";
import { SEARCH_SCOPES } from "@features/search/searchScopes";
import type { SearchScope } from "@features/search/searchScopes";
import { Avatar } from "@shared/components/Avatar";
import { ChipRow } from "@shared/components/ChipRow";
import { ControlRow } from "@shared/components/ControlRow";
import { EmptyState } from "@shared/components/EmptyState";
import { FilterButton } from "@shared/components/FilterButton";
import { IconButton } from "@shared/components/IconButton";
import { IconTile } from "@shared/components/IconTile";
import { ListRow } from "@shared/components/ListRow";
import { NoMatches } from "@shared/components/NoMatches";
import { OfflineState } from "@shared/components/OfflineState";
import { Rows } from "@shared/components/Rows";
import { Screen } from "@shared/components/Screen";
import { ScreenHeader } from "@shared/components/ScreenHeader";
import { ScreenList } from "@shared/components/ScreenList";
import { SectionHeader } from "@shared/components/SectionHeader";
import { useOffline } from "@shared/hooks/useOffline";
import { readState } from "@shared/lib/failedRead";
import { openRoute } from "@shared/navigation/openRoute";
import { SPACE } from "@theme/tokens";

const MARK = 40;

function isScope(value: string | undefined): value is SearchScope {
  return SEARCH_SCOPES.some((scope) => scope.value === value);
}

export function SearchScreen() {
  const { user } = useAuth();
  const { domain } = useLocalSearchParams<{ domain?: string }>();
  const [query, setQuery] = useState("");
  const [scope, setScope] = useState<SearchScope>(isScope(domain) ? domain : "all");
  const [filters, setFilters] = useState(NO_FILTERS);
  const [filterOpen, setFilterOpen] = useState(false);
  const search = useContentSearch(query, scope, filters);
  const results = search.data;
  const urns = useMemo(() => (results ?? []).map((result) => result.urn), [results]);
  const bookmarks = useResultBookmarks(urns);
  const startAgentChat = useStartAgentChat();
  const createDm = useCreateDm();

  const openChat = (channelId: string | undefined) => {
    if (channelId) router.push(`/chat/${channelId}`);
  };

  // A person and an agent have no page of their own on the phone. Their conversation opens.
  const actionOf = (item: SerializedSearchResult): (() => void) | undefined => {
    if (item.type === SearchResultType.AGENT) {
      return () => startAgentChat.mutate(item.id, { onSuccess: openChat });
    }
    if (item.type === SearchResultType.USER) {
      if (item.id === user?.id) return () => router.push("/you");
      return () =>
        createDm.mutate([item.id], {
          onSuccess: ({ channel }) => openChat(channel?.id),
        });
    }
    const { route } = item;
    return route ? () => openRoute(route) : undefined;
  };

  const lineOf = useResultLine(search.active ? results : undefined);
  const narrowed = filterLine(search.parsed);

  return (
    <Screen
      header={
        <ScreenHeader
          title="Search"
          search={{
            mode: "field",
            placeholder:
              scope === "all" ? "Search everything" : `Search ${labelOf(scope).toLowerCase()}`,
            value: query,
            onChangeText: setQuery,
            autoFocus: true,
          }}
        />
      }
    >
      <ScreenList
        data={search.active ? results : []}
        keyExtractor={(item) => item.urn}
        state={!search.active || results ? "ready" : search.isError ? "error" : "loading"}
        onRetry={() => void search.refetch()}
        controlRow={
          <ControlRow
            trailing={
              <FilterButton count={filterCount(filters)} onPress={() => setFilterOpen(true)} />
            }
          >
            <ChipRow
              items={SEARCH_SCOPES}
              value={scope}
              onChange={setScope}
              accessibilityLabel="Where to search"
            />
          </ControlRow>
        }
        ListHeaderComponent={
          search.active && narrowed ? (
            <SectionHeader
              title={narrowed}
              action={
                filterCount(filters) > 0
                  ? { label: "Clear", onPress: () => setFilters(NO_FILTERS) }
                  : undefined
              }
              style={styles.narrowed}
            />
          ) : undefined
        }
        renderItem={({ item }) => {
          const open = actionOf(item);
          return (
            <ResultRow
              item={item}
              line={lineOf(item)}
              bookmarked={bookmarks.isBookmarked(item.urn)}
              onBookmark={() => bookmarks.toggle(item.urn)}
              onPress={
                open &&
                (() => {
                  Keyboard.dismiss();
                  rememberSearch(query);
                  open();
                })
              }
            />
          );
        }}
        empty={
          search.active ? (
            <NoMatches
              text={
                scope !== "all"
                  ? `Nothing in ${labelOf(scope).toLowerCase()} matches.`
                  : search.parsed.text
                    ? "Try another word, or fewer of them."
                    : "Nothing fits these filters. Turn one off to see more."
              }
              action={
                scope === "all"
                  ? undefined
                  : { label: "Search everything", onPress: () => setScope("all") }
              }
            />
          ) : (
            <StartPage onSearch={setQuery} />
          )
        }
      />
      <SearchFilterSheet
        visible={filterOpen}
        onClose={() => setFilterOpen(false)}
        filters={filters}
        onChange={setFilters}
      />
    </Screen>
  );
}

function labelOf(scope: SearchScope): string {
  return SEARCH_SCOPES.find((candidate) => candidate.value === scope)?.label ?? "";
}

function ResultRow({
  item,
  line,
  bookmarked,
  onPress,
  onBookmark,
}: {
  item: SerializedSearchResult;
  line: string;
  bookmarked: boolean;
  onPress?: () => void;
  onBookmark: () => void;
}) {
  const bookmark = {
    label: bookmarked ? `Remove bookmark of ${item.title}` : `Bookmark ${item.title}`,
    onPress: onBookmark,
  };
  return (
    <ListRow
      leading={<ResultMark item={item} />}
      title={item.title}
      subtitle={line}
      onPress={onPress}
      trailing={
        <IconButton
          icon={BookmarkSimple}
          iconSize={22}
          tone="secondary"
          active={bookmarked}
          {...bookmark}
          style={styles.bookmark}
        />
      }
      spokenActions={[bookmark]}
    />
  );
}

function ResultMark({ item }: { item: SerializedSearchResult }) {
  switch (item.type) {
    case SearchResultType.USER:
      return <Avatar name={item.title} size={40} />;
    case SearchResultType.AGENT:
      return <Avatar name={item.title} size={40} isAgent />;
    case SearchResultType.TEAM:
      return <Avatar name={item.title} size={40} shape="team" />;
    default:
      return <IconTile icon={resultIcon(item)} />;
  }
}

/** Before the first letter: what was searched and opened last. */
function StartPage({ onSearch }: { onSearch: (text: string) => void }) {
  const searches = useRecentSearches();
  const recentQuery = useRecentItems();
  const offline = useOffline();
  const recent = recentQuery.data ?? [];
  const lineOf = useResultLine(recent);
  if (searches.length === 0 && recent.length === 0) {
    if (readState(recentQuery) === "loading") return offline ? <OfflineState /> : null;
    return (
      <EmptyState
        icon={MagnifyingGlass}
        title="Find anything"
        text="Notes, files, chats, events, tasks, people and agents."
      />
    );
  }
  return (
    <>
      {searches.length > 0 ? (
        <>
          <SectionHeader
            title="Recent searches"
            action={{ label: "Clear", onPress: forgetSearches }}
            style={styles.section}
          />
          <Rows>
            {searches.map((text) => (
              <ListRow
                key={text}
                icon={ClockCounterClockwise}
                iconSlot={MARK}
                title={text}
                onPress={() => onSearch(text)}
              />
            ))}
          </Rows>
        </>
      ) : null}
      {recent.length > 0 ? (
        <>
          <SectionHeader title="Recently opened" style={styles.section} />
          <Rows>
            {recent.map((item) => (
              <ListRow
                key={item.urn}
                leading={<IconTile icon={resultIcon(item)} />}
                title={item.title || "Untitled"}
                subtitle={lineOf(item)}
                onPress={item.route ? () => openRoute(item.route!) : undefined}
                accessibilityRole="link"
              />
            ))}
          </Rows>
        </>
      ) : null}
    </>
  );
}

const styles = StyleSheet.create({
  bookmark: { marginRight: -SPACE.md, marginVertical: -SPACE.sm },
  section: { paddingTop: SPACE.xl },
  narrowed: { paddingTop: SPACE.sm },
});
