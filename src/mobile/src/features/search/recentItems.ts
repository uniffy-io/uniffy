import { useEffect, useMemo } from "react";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { useQuery } from "@tanstack/react-query";
import { UrnAvailability } from "@uniffy/proto/search/v1/search_pb";
import { useAuth } from "@core/providers/AuthContext";
import { remembered, urnOfPath } from "@features/search/recentUrns";
import { resolveUrns } from "@shared/mentions/mentionApi";
import { resolvedToResult } from "@features/search/searchSerializer";
import { createValueStore, useStoreValue } from "@shared/lib/valueStore";

const STORAGE_PREFIX = "uniffy_recent_items:";
const SHOWN = 8;

type Lists = Record<string, string[]>;

/** Per person and organization. Only urns are kept, so names never stay on the phone. */
const lists = createValueStore<Lists>({});
const loading = new Map<string, Promise<void>>();

function load(key: string): Promise<void> {
  const running = loading.get(key);
  if (running) return running;
  const read = (async () => {
    let stored: string[] = [];
    try {
      const parsed: unknown = JSON.parse(
        (await AsyncStorage.getItem(STORAGE_PREFIX + key)) ?? "[]",
      );
      if (Array.isArray(parsed)) stored = parsed.filter((urn) => typeof urn === "string");
    } catch {
      // Nothing remembered, the list starts again.
    }
    lists.set({ ...lists.get(), [key]: stored });
  })();
  loading.set(key, read);
  return read;
}

async function remember(key: string, urn: string): Promise<void> {
  await load(key);
  const before = lists.get()[key] ?? [];
  if (before[0] === urn) return;
  const next = remembered(before, urn);
  lists.set({ ...lists.get(), [key]: next });
  await AsyncStorage.setItem(STORAGE_PREFIX + key, JSON.stringify(next)).catch(() => {});
}

function useListKey(): string | null {
  const { user, organizationId } = useAuth();
  return user?.id && organizationId ? `${user.id}:${organizationId}` : null;
}

/** Notes every item whose page is on screen. */
export function useRememberOpened(pathname: string): void {
  const key = useListKey();
  useEffect(() => {
    const urn = urnOfPath(pathname);
    if (key && urn) void remember(key, urn);
  }, [key, pathname]);
}

/** The newest of them, with the names and the access of this moment. */
export function useRecentItems() {
  const { organizationId } = useAuth();
  const key = useListKey();
  useEffect(() => {
    if (key) void load(key);
  }, [key]);
  const all = useStoreValue(lists);
  const urns = useMemo(() => (key ? (all[key] ?? []) : []), [all, key]);
  return useQuery({
    queryKey: ["recent-items", organizationId, urns],
    enabled: !!organizationId && urns.length > 0,
    // A deleted item goes at the next look, whatever the server told.
    staleTime: 0,
    queryFn: async ({ signal }) => {
      const { resolved } = await resolveUrns({ organizationId: organizationId!, urns }, { signal });
      return urns
        .filter((urn) => resolved[urn]?.availability === UrnAvailability.AVAILABLE)
        .slice(0, SHOWN)
        .map((urn) => resolvedToResult(urn, resolved[urn]));
    },
  });
}
