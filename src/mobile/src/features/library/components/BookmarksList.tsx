import React, { useCallback, useEffect, useMemo } from "react";
import { BookmarkSimple } from "phosphor-react-native";
import { EmptyState } from "@shared/components/EmptyState";
import { NextPage } from "@shared/components/NextPage";
import { ScreenList } from "@shared/components/ScreenList";
import { SectionHeader } from "@shared/components/SectionHeader";
import type { UrnType } from "@shared/lib/contentTypes";
import { compactAgeOf } from "@shared/lib/dateFormatting";
import { previewText } from "@shared/lib/previewText";
import { useLiveText } from "@shared/mentions/mentionStore";
import type { SerializedBookmarkItem } from "@features/bookmarks/bookmarksSerializer";
import { useBookmarkItems, useToggleBookmark } from "@features/bookmarks/useBookmarks";
import { LibraryRow } from "@features/library/components/LibraryRow";
import { ActiveTypeFilter, NothingOfType } from "@features/library/components/TypeFilter";
import { bookmarkRows } from "@features/library/libraryRows";
import { toContentTypes } from "@features/library/libraryTypes";
import { SPACE } from "@theme/tokens";

/** What the reader saved, newest first. */
export function BookmarksList({ types, onClear }: { types: UrnType[]; onClear: () => void }) {
  const bookmarks = useBookmarkItems(useMemo(() => toContentTypes(types), [types]));
  const { mutate: toggleBookmark } = useToggleBookmark();
  const rows = useMemo(
    () => bookmarkRows(bookmarks.data?.pages.flatMap((page) => page.items) ?? []),
    [bookmarks.data],
  );

  const { hasNextPage, isFetchingNextPage, isFetchNextPageError, fetchNextPage } = bookmarks;
  const loadMore = useCallback(() => {
    if (hasNextPage && !isFetchingNextPage && !isFetchNextPageError) void fetchNextPage();
  }, [hasNextPage, isFetchingNextPage, isFetchNextPageError, fetchNextPage]);
  // The first pages can hold nothing but items that are out of reach by now. An empty list never
  // reports its end, so the search for readable ones goes on from here.
  const nothingYet = rows.length === 0;
  useEffect(() => {
    if (nothingYet) loadMore();
  }, [nothingYet, loadMore]);

  const state = !nothingYet
    ? "ready"
    : bookmarks.isPending
      ? "loading"
      : bookmarks.isError || !bookmarks.data
        ? "error"
        : hasNextPage
          ? "loading"
          : "ready";

  return (
    <ScreenList
      data={rows}
      keyExtractor={(row) => row.key}
      renderItem={({ item: row }) =>
        row.kind === "section" ? (
          <SectionHeader title={row.title} style={{ paddingTop: SPACE.lg }} />
        ) : (
          <SavedRow item={row.item} onRemove={() => toggleBookmark(row.item.urn)} />
        )
      }
      ListHeaderComponent={<ActiveTypeFilter selected={types} onClear={onClear} />}
      state={state}
      onRetry={() => void bookmarks.refetch()}
      empty={
        types.length > 0 ? (
          <NothingOfType onClear={onClear} />
        ) : (
          <EmptyState
            icon={BookmarkSimple}
            title="No bookmarks yet"
            text="Bookmark a note, a file, a message or an event, and you find it here."
          />
        )
      }
      refresh={{
        refreshing: bookmarks.isRefetching && !isFetchingNextPage && !bookmarks.isPlaceholderData,
        onRefresh: () => void bookmarks.refetch(),
      }}
      onEndReached={loadMore}
      onEndReachedThreshold={0.4}
      ListFooterComponent={
        <NextPage
          loading={isFetchingNextPage && !nothingYet}
          failed={isFetchNextPageError}
          onRetry={() => void fetchNextPage()}
        />
      }
    />
  );
}

function SavedRow({ item, onRemove }: { item: SerializedBookmarkItem; onRemove: () => void }) {
  const text = useLiveText(item.description);
  // A message has its sender and channel here, everything else the start of its text.
  const place = item.type === "CHAT_MESSAGE" ? text : previewText(text, item.title);
  return (
    <LibraryRow
      type={item.type}
      title={item.title}
      subtitle={[item.typeLabel, place].filter(Boolean).join(" \u00b7 ")}
      age={compactAgeOf(item.createdAt)}
      route={item.route}
      unavailable={item.availability === "available" ? undefined : item.availability}
      onRemove={onRemove}
    />
  );
}
