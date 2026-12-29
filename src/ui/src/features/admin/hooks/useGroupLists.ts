import { useCallback, useEffect } from "react";
import { useAppDispatch, useAppSelector } from "@/app/hooks";
import {
  fetchAccessGroups,
  fetchTeams,
  type AccessGroupsQuery,
} from "@/features/admin/store/groupListsThunks";

/** One page of access groups. Follows the query and keeps the last page on screen meanwhile. */
export function useAccessGroups({ page, search }: AccessGroupsQuery) {
  const dispatch = useAppDispatch();
  const list = useAppSelector((state) => state.groupLists.accessGroups);

  const refresh = useCallback(() => {
    void dispatch(fetchAccessGroups({ page, search }));
  }, [dispatch, page, search]);

  useEffect(refresh, [refresh]);

  return { ...list, refresh };
}

/** Every team of the organization, read again whenever a surface that shows them opens. */
export function useTeams() {
  const dispatch = useAppDispatch();
  const list = useAppSelector((state) => state.groupLists.teams);

  const refresh = useCallback(() => {
    void dispatch(fetchTeams());
  }, [dispatch]);

  useEffect(refresh, [refresh]);

  return { ...list, refresh };
}
