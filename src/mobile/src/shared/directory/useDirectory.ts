import { useMemo } from "react";
import { useQueries, useQuery, type UseQueryResult } from "@tanstack/react-query";
import { useAuth } from "@core/providers/AuthContext";
import { directoryApi } from "@shared/directory/directoryApi";
import { idsToLookUp, lookUpSubject } from "@shared/directory/directoryLookup";
import {
  groupSubject,
  memberSubject,
  type DirectorySubject,
} from "@shared/directory/directorySerializer";

const STALE_MS = 5 * 60 * 1000;
const PAGE = { page: 1, pageSize: 200 };
const NO_IDS: readonly string[] = [];

// A constant, so the result keeps its identity until an answer changes it.
const foundSubjects = (results: UseQueryResult<DirectorySubject | null>[]) =>
  results.flatMap((result) => result.data ?? []);

/**
 * People and groups of the organization by id: the first page, and whoever of `ids` lies beyond it.
 * Pass every id the screen shows a name or an avatar for, and use `usePeoplePicker` to list people.
 */
export function useDirectory(ids: readonly string[] = NO_IDS) {
  const { organizationId, isAuthenticated } = useAuth();
  const enabled = !!organizationId && isAuthenticated;

  const page = useQuery({
    queryKey: ["directory", organizationId],
    enabled,
    staleTime: STALE_MS,
    queryFn: async (): Promise<DirectorySubject[]> => {
      const [members, groups] = await Promise.all([
        directoryApi.listMembers({ organizationId: organizationId!, pagination: PAGE }),
        directoryApi.listGroups({ organizationId: organizationId!, pagination: PAGE }),
      ]);
      return [...members.members.map(memberSubject), ...groups.groups.map(groupSubject)];
    },
  });

  const pageById = useMemo(
    () => new Map((page.data ?? []).map((subject) => [subject.id, subject])),
    [page.data],
  );
  const beyondPage = useMemo(
    () => (enabled && page.isFetched ? idsToLookUp(ids, pageById) : []),
    [enabled, page.isFetched, ids, pageById],
  );
  const lookedUp = useQueries({
    queries: beyondPage.map((id) => ({
      queryKey: ["directory-subject", organizationId, id],
      staleTime: STALE_MS,
      queryFn: () => lookUpSubject(organizationId!, id),
    })),
    combine: foundSubjects,
  });

  const byId = useMemo(
    () =>
      lookedUp.length === 0
        ? pageById
        : new Map([...pageById, ...lookedUp.map((subject) => [subject.id, subject] as const)]),
    [pageById, lookedUp],
  );

  return { byId, isLoading: page.isLoading };
}
