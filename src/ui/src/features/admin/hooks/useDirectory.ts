import { useEffect } from "react";
import type { ThunkAction, UnknownAction } from "@reduxjs/toolkit";
import { useAppDispatch, useAppSelector } from "@/app/hooks";
import type { RootState } from "@/app/store";
import { fetchGroups, fetchMembers } from "@/features/admin/store/adminThunks";
import type { SerializedMemberInfo } from "@/features/admin/store/adminSlice";
import { selectMembersById } from "@/features/admin/store/directoryLookupSlice";
import { requestDirectoryIds } from "@/features/admin/store/directoryLookupThunks";

type DirectoryThunk = ThunkAction<void, RootState, undefined, UnknownAction>;

// A page can mount dozens of these hooks in one commit, and their effects all hold the flags from
// before the first dispatch. Checking the store instead lets only the first one fetch.
const loadMembersPage: DirectoryThunk = (dispatch, getState) => {
  const { membersFetched, membersLoading } = getState().admin;
  if (!membersFetched && !membersLoading) void dispatch(fetchMembers());
};

const loadGroupsPage: DirectoryThunk = (dispatch, getState) => {
  const { groupsFetched, groupsLoading } = getState().admin;
  if (!groupsFetched && !groupsLoading) void dispatch(fetchGroups());
};

/** Loads the first page of people once. True when it settled, so ids it lacks can be asked for. */
export function useMembersPage(needed = true): boolean {
  const dispatch = useAppDispatch();
  const organizationId = useAppSelector((state) => state.auth.currentOrganizationId);
  const fetched = useAppSelector((state) => state.admin.membersFetched);
  const loading = useAppSelector((state) => state.admin.membersLoading);

  useEffect(() => {
    // No org context (a pure platform operator): there is no directory to resolve against.
    if (needed && organizationId && !fetched && !loading) dispatch(loadMembersPage);
  }, [dispatch, needed, organizationId, fetched, loading]);

  return Boolean(organizationId) && fetched && !loading;
}

/** The groups counterpart of `useMembersPage`. */
export function useGroupsPage(): boolean {
  const dispatch = useAppDispatch();
  const organizationId = useAppSelector((state) => state.auth.currentOrganizationId);
  const fetched = useAppSelector((state) => state.admin.groupsFetched);
  const loading = useAppSelector((state) => state.admin.groupsLoading);

  useEffect(() => {
    if (organizationId && !fetched && !loading) dispatch(loadGroupsPage);
  }, [dispatch, organizationId, fetched, loading]);

  return Boolean(organizationId) && fetched && !loading;
}

/** One person by id. Undefined while unknown, for an agent and for someone who left. */
export function useDirectoryMember(userId: string): SerializedMemberInfo | undefined {
  const ready = useMembersPage(Boolean(userId));
  const isSelf = useAppSelector((state) => state.auth.user?.id === userId);
  const member = useAppSelector((state) => selectMembersById(state).get(userId));
  const missing = ready && Boolean(userId) && !isSelf && !member;

  useEffect(() => {
    if (missing) requestDirectoryIds([userId]);
  }, [missing, userId]);

  return member;
}
