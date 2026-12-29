import { createAsyncThunk } from "@reduxjs/toolkit";
import { timestampDate, timestampFromDate } from "@bufbuild/protobuf/wkt";
import { presenceApi } from "@/features/presence/api/presenceApi";
import { peopleOnScreen } from "@/features/presence/store/peopleOnScreen";
import {
  replacePresence,
  updateBulkPresence,
  setMyCustomStatus,
  clearMyCustomStatus,
} from "@/features/presence/store/presenceSlice";
import type { CustomStatus, PresenceByUser } from "@/features/presence/store/presenceSlice";
import type { AppDispatch, RootState } from "@/app/store";

// What the server takes in one call.
const PEOPLE_PER_REQUEST = 200;

const STATUS_NAMES: Record<number, string> = { 1: "online", 2: "away", 3: "dnd", 4: "offline" };

/** People without a live session are missing from the answer. */
async function readPresence(organizationId: string, userIds: string[]): Promise<PresenceByUser> {
  const chunks: string[][] = [];
  for (let start = 0; start < userIds.length; start += PEOPLE_PER_REQUEST) {
    chunks.push(userIds.slice(start, start + PEOPLE_PER_REQUEST));
  }
  const responses = await Promise.all(
    chunks.map((chunk) => presenceApi.getBulkPresence({ organizationId, userIds: chunk })),
  );

  const people: PresenceByUser = {};
  for (const response of responses) {
    for (const [userId, presence] of Object.entries(response.presences)) {
      people[userId] = {
        status: STATUS_NAMES[presence.status] ?? "offline",
        customStatus:
          presence.statusEmoji || presence.statusText
            ? {
                emoji: presence.statusEmoji,
                text: presence.statusText,
                expiresAt: presence.statusExpiresAt
                  ? timestampDate(presence.statusExpiresAt).toISOString()
                  : null,
              }
            : undefined,
      };
    }
  }
  return people;
}

export const fetchBulkPresence = createAsyncThunk(
  "presence/fetchBulkPresence",
  async (
    { organizationId, userIds }: { organizationId: string; userIds: string[] },
    { dispatch, rejectWithValue },
  ) => {
    try {
      const people = await readPresence(organizationId, userIds);
      dispatch(updateBulkPresence(people));
      return people;
    } catch (error) {
      return rejectWithValue(error instanceof Error ? error.message : "Failed to fetch presence");
    }
  },
);

/** Reads the people on screen again. Everyone else is forgotten and read when they next appear. */
export const refreshPresence =
  () =>
  async (dispatch: AppDispatch, getState: () => RootState): Promise<void> => {
    const organizationId = getState().auth.currentOrganizationId;
    if (!organizationId) return;
    try {
      const people = await readPresence(organizationId, peopleOnScreen());
      if (getState().auth.currentOrganizationId !== organizationId) return;
      dispatch(replacePresence(people));
    } catch {
      // The last known statuses stay until the next event.
    }
  };

export const setCustomStatus = createAsyncThunk(
  "presence/setCustomStatus",
  async (
    { emoji, text, expiresAt }: { emoji: string; text: string; expiresAt?: Date },
    { dispatch, getState, rejectWithValue },
  ) => {
    try {
      const state = getState() as RootState;
      const userId = state.auth.user?.id;
      if (!userId) return rejectWithValue("Not authenticated");

      const customStatus: CustomStatus = {
        emoji,
        text,
        expiresAt: expiresAt?.toISOString() ?? null,
      };
      dispatch(setMyCustomStatus({ userId, customStatus }));

      await presenceApi.setCustomStatus({
        emoji,
        text,
        expiresAt: expiresAt ? timestampFromDate(expiresAt) : undefined,
      });

      return customStatus;
    } catch (error) {
      return rejectWithValue(
        error instanceof Error ? error.message : "Failed to set custom status",
      );
    }
  },
);

export const clearCustomStatusThunk = createAsyncThunk(
  "presence/clearCustomStatus",
  async (_, { dispatch, getState, rejectWithValue }) => {
    try {
      const state = getState() as RootState;
      const userId = state.auth.user?.id;
      if (!userId) return rejectWithValue("Not authenticated");

      dispatch(clearMyCustomStatus(userId));
      await presenceApi.clearCustomStatus({});
    } catch (error) {
      return rejectWithValue(
        error instanceof Error ? error.message : "Failed to clear custom status",
      );
    }
  },
);
