import React, { useCallback, useMemo, useState } from "react";
import { StyleSheet } from "react-native";
import { useLocalSearchParams } from "expo-router";
import { Tag as TagIcon } from "phosphor-react-native";
import { AppText } from "@shared/components/AppText";
import { EmptyState } from "@shared/components/EmptyState";
import { NotOpened } from "@shared/components/ErrorState";
import { filterAction } from "@shared/components/menuItems";
import { Screen } from "@shared/components/Screen";
import { ScreenHeader } from "@shared/components/ScreenHeader";
import { ScreenList } from "@shared/components/ScreenList";
import { SectionHeader } from "@shared/components/SectionHeader";
import type { UrnType } from "@shared/lib/contentTypes";
import { compactAgeOf } from "@shared/lib/dateFormatting";
import { LibraryRow } from "@features/library/components/LibraryRow";
import { NextPage } from "@shared/components/NextPage";
import { NoMatches } from "@shared/components/NoMatches";
import { ActiveTypeFilter, TypeFilterSheet } from "@features/library/components/TypeFilter";
import { taggedRows } from "@features/library/libraryRows";
import type { TaggedRow } from "@features/library/libraryRows";
import { LIBRARY_TYPES, TAG_FILTER_TYPES, toContentTypes } from "@features/library/libraryTypes";
import { previewText } from "@shared/lib/previewText";
import { useLiveText } from "@shared/mentions/mentionStore";
import type { SerializedTaggedItem } from "@features/tags/tagSerializer";
import { useTagContent } from "@features/tags/useTags";
import { GUTTER, SPACE } from "@theme/tokens";

export function TagContentScreen() {
  const { id, name, count, description } = useLocalSearchParams<{
    id: string;
    name?: string;
    count?: string;
    description?: string;
  }>();
  const [selected, setSelected] = useState<UrnType[]>([]);
  const clearTypes = () => setSelected([]);
  const [filterOpen, setFilterOpen] = useState(false);
  const contentTypes = useMemo(() => toContentTypes(selected), [selected]);
  const content = useTagContent(id, contentTypes);
  const { hasNextPage, isFetchingNextPage, isFetchNextPageError, fetchNextPage } = content;

  const rows = useMemo(
    () =>
      taggedRows(
        content.data?.pages.flatMap((page) => page.items) ?? [],
        !!content.data && !hasNextPage,
      ),
    [content.data, hasNextPage],
  );
  const loadMore = useCallback(() => {
    if (hasNextPage && !isFetchingNextPage && !isFetchNextPageError) void fetchNextPage();
  }, [hasNextPage, isFetchingNextPage, isFetchNextPageError, fetchNextPage]);

  // The count rides in on the route, so a deep link can carry anything.
  const knownCount = count ? Number(count) : NaN;
  const subtitle = Number.isInteger(knownCount)
    ? `${knownCount.toLocaleString("en-US")} ${knownCount === 1 ? "item" : "items"}`
    : undefined;

  return (
    <Screen
      header={
        <ScreenHeader
          title={name || "Tag"}
          subtitle={subtitle}
          actions={[filterAction(selected.length, { onPress: () => setFilterOpen(true) })]}
        />
      }
    >
      <ScreenList
        data={rows}
        keyExtractor={(row) => row.key}
        renderItem={renderRow}
        ListHeaderComponent={
          <>
            {description ? (
              <AppText variant="subhead" tone="secondary" style={styles.description}>
                {description}
              </AppText>
            ) : null}
            <ActiveTypeFilter selected={selected} onClear={clearTypes} />
          </>
        }
        state={
          rows.length > 0
            ? "ready"
            : content.isPending
              ? "loading"
              : content.isError || !content.data
                ? "error"
                : "ready"
        }
        error={
          <NotOpened
            what="tag"
            error={content.error}
            onRetry={() => void content.refetch()}
            retrying={content.isRefetching}
          />
        }
        empty={
          selected.length > 0 ? (
            <NoMatches
              text="Pick other types, or look at everything."
              action={{ label: "Show all", onPress: clearTypes }}
            />
          ) : (
            <EmptyState
              icon={TagIcon}
              title="Nothing tagged yet"
              text="Open a note, a file or a task and add this tag."
            />
          )
        }
        refresh={{
          refreshing: content.isRefetching && !isFetchingNextPage && !content.isPlaceholderData,
          onRefresh: () => void content.refetch(),
        }}
        onEndReached={loadMore}
        onEndReachedThreshold={0.4}
        ListFooterComponent={
          <NextPage
            loading={isFetchingNextPage}
            failed={isFetchNextPageError}
            onRetry={() => void fetchNextPage()}
          />
        }
      />
      <TypeFilterSheet
        visible={filterOpen}
        onClose={() => setFilterOpen(false)}
        types={TAG_FILTER_TYPES}
        selected={selected}
        onChange={setSelected}
      />
    </Screen>
  );
}

function renderRow({ item: row }: { item: TaggedRow }) {
  return row.kind === "section" ? (
    <SectionHeader title={row.title} count={row.count} style={styles.section} />
  ) : (
    <TaggedItemRow item={row.item} />
  );
}

function TaggedItemRow({ item }: { item: SerializedTaggedItem }) {
  const text = useLiveText(item.snippet);
  // The heading above names the type, so it stands in only where there is no text to show.
  const subtitle =
    previewText(text, item.title) || (item.type ? LIBRARY_TYPES[item.type].label : "Item");
  return (
    <LibraryRow
      type={item.type}
      title={item.title}
      subtitle={subtitle}
      age={compactAgeOf(item.updatedAt)}
      route={item.route}
    />
  );
}

const styles = StyleSheet.create({
  description: { paddingHorizontal: GUTTER, paddingTop: SPACE.sm },
  section: { paddingTop: SPACE.lg },
});
