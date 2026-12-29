import { create } from "@bufbuild/protobuf";
import type { SearchResultItem } from "@uniffy/proto/search/v1/search_pb";
import { SearchResultItemSchema, SearchResultType } from "@uniffy/proto/search/v1/search_pb";
import { createSealedRecents } from "@/shared/crypto/sealedRecents";

export interface RecentItem {
  urn: string;
  title: string;
  type: SearchResultType;
  url: string;
}

/** What each user opened lately in each organization, for the spotlight before a query is typed. */
export const recentItems = createSealedRecents<RecentItem>({
  name: "recent-items",
  limit: 10,
  idOf: (item) => item.urn,
});

export function recordRecentItem(organizationId: string, userId: string, item: RecentItem): void {
  if (!item.title.trim() || item.type === SearchResultType.CALL) return;
  void recentItems.record({ organizationId, userId }, item);
}

/** Drops this tab's copy in every organization; `clearSealedValues` covers the device. */
export function clearRecentItemsForUser(userId: string): void {
  recentItems.forget((scope) => scope.userId === userId);
}

export function recentItemToSearchResult(item: RecentItem): SearchResultItem {
  return create(SearchResultItemSchema, {
    urn: item.urn,
    title: item.title,
    type: item.type,
    url: item.url,
  });
}
