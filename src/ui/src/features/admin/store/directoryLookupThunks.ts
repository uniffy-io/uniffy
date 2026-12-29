import { createAsyncThunk } from "@reduxjs/toolkit";
import type { AppDispatch, RootState } from "@/app/store";
import { getState, getStoreRef } from "@/app/storeRef";
import { adminApi } from "@/features/admin/api/adminApi";
import { serializeGroupInfo, serializeMemberInfo } from "@/features/admin/store/adminSlice";
import { groupsFound, idsAsked, membersFound } from "@/features/admin/store/directoryLookupSlice";
import { isUuid } from "@/shared/utils/uuid";

const BATCH_MS = 50;
const RETRY_MS = 30_000;
/** The server's cap on the ids of one request. */
const MAX_IDS_PER_REQUEST = 200;

/**
 * Asks for people first, then for groups among the ids that are nobody. Resolves to the ids a
 * failed request left open: a missing name is not worth a toast.
 */
export const lookUpDirectoryIds = createAsyncThunk<string[], string[], { state: RootState }>(
  "directoryLookup/lookUp",
  async (ids, { dispatch, getState: getRootState, signal }) => {
    const organizationId = getRootState().auth.currentOrganizationId;
    if (!organizationId) return [];
    const pagination = { page: 1, pageSize: MAX_IDS_PER_REQUEST };
    let open = ids;
    try {
      const { members } = await adminApi.listMembers({ organizationId, userIds: open, pagination });
      dispatch(membersFound(members.map(serializeMemberInfo)));
      const people = new Set(members.map((member) => member.userId));
      open = open.filter((id) => !people.has(id));
      if (open.length === 0 || signal.aborted) return [];
      const { groups } = await adminApi.listGroups({ organizationId, groupIds: open, pagination });
      dispatch(groupsFound(groups.map(serializeGroupInfo)));
      return [];
    } catch {
      return open;
    }
  },
);

let waiting: { organizationId: string; ids: Set<string> } | null = null;
let timer: ReturnType<typeof setTimeout> | undefined;

function enqueue(organizationId: string, ids: string[]): void {
  if (waiting?.organizationId !== organizationId) waiting = { organizationId, ids: new Set() };
  for (const id of ids) waiting.ids.add(id);
  timer ??= setTimeout(flush, BATCH_MS);
}

function flush(): void {
  timer = undefined;
  const batch = waiting;
  waiting = null;
  const store = getStoreRef();
  if (!store || batch?.organizationId !== store.getState().auth.currentOrganizationId) return;
  const ids = [...batch.ids];
  store.dispatch(idsAsked(ids));
  for (let from = 0; from < ids.length; from += MAX_IDS_PER_REQUEST) {
    void lookUp(
      store.dispatch as AppDispatch,
      batch.organizationId,
      ids.slice(from, from + MAX_IDS_PER_REQUEST),
    );
  }
}

async function lookUp(dispatch: AppDispatch, organizationId: string, ids: string[]) {
  const result = await dispatch(lookUpDirectoryIds(ids));
  const open = lookUpDirectoryIds.fulfilled.match(result) ? result.payload : [];
  if (open.length === 0) return;
  setTimeout(() => {
    if (getState()?.auth.currentOrganizationId === organizationId) enqueue(organizationId, open);
  }, RETRY_MS);
}

/**
 * Resolves ids the loaded page lacks. Callers of the same moment share one request, and an id is
 * asked for once per organization visit however often it is requested.
 */
export function requestDirectoryIds(ids: string[]): void {
  const state = getState();
  const organizationId = state?.auth.currentOrganizationId;
  if (!state || !organizationId) return;
  // One malformed id (a placeholder, an external sender) makes the server refuse the whole batch.
  const open = ids.filter((id) => isUuid(id) && !state.directoryLookup.asked[id]);
  if (open.length > 0) enqueue(organizationId, open);
}
