import { configureStore } from "@reduxjs/toolkit";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { showsPresenceOf } from "@/features/presence/store/peopleOnScreen";
import {
  presenceReducer,
  updatePresenceWithCustomStatus,
} from "@/features/presence/store/presenceSlice";
import { refreshPresence } from "@/features/presence/store/presenceThunks";

const api = vi.hoisted(() => ({ getBulkPresence: vi.fn() }));
vi.mock("@/features/presence/api/presenceApi", () => ({ presenceApi: api }));

const ONLINE = 1;
const AWAY = 2;
const LUNCH = { emoji: "", text: "Lunch", expiresAt: null };

function newStore() {
  return configureStore({
    reducer: {
      presence: presenceReducer,
      auth: (
        state: { currentOrganizationId: string } = { currentOrganizationId: "org" },
        action,
      ) => (action.type === "switch" ? { currentOrganizationId: "other" } : state),
    },
  });
}

let store: ReturnType<typeof newStore>;
let leave: (() => void)[];

const show = (...userIds: string[]) => leave.push(...userIds.map(showsPresenceOf));
const refresh = () => store.dispatch(refreshPresence() as never) as unknown as Promise<void>;
const answers = (presences: Record<string, { status: number; statusText?: string }>) =>
  api.getBulkPresence.mockResolvedValueOnce({ presences });

beforeEach(() => {
  leave = [];
  api.getBulkPresence.mockReset();
  store = newStore();
  for (const userId of ["ada", "ben", "cleo"]) {
    store.dispatch(updatePresenceWithCustomStatus({ userId, status: "away", customStatus: LUNCH }));
  }
});

afterEach(() => leave.forEach((stop) => stop()));

it("shows what changed for people on screen, those who came online included", async () => {
  show("ada", "ben", "dan");
  answers({ ada: { status: ONLINE }, dan: { status: AWAY, statusText: "Lunch" } });

  await refresh();

  expect(api.getBulkPresence.mock.calls).toEqual([
    [{ organizationId: "org", userIds: ["ada", "ben", "dan"] }],
  ]);
  // Ben left during the gap. Cleo is on no screen and is read on the next appearance.
  expect(store.getState().presence.statuses).toEqual({ ada: "online", dan: "away" });
  expect(Object.keys(store.getState().presence.customStatuses)).toEqual(["dan"]);
});

it("asks for a person as long as one component shows them", async () => {
  show("ada", "ada", "ben");
  leave[0]();
  leave[2]();
  answers({});
  await refresh();
  expect(api.getBulkPresence.mock.calls[0][0].userIds).toEqual(["ada"]);
  leave = [leave[1]];
});

it("asks for at most two hundred people at once", async () => {
  show(...Array.from({ length: 401 }, (_, index) => `person${index}`));
  api.getBulkPresence.mockResolvedValue({ presences: {} });
  await refresh();
  expect(api.getBulkPresence.mock.calls.map(([request]) => request.userIds.length)).toEqual([
    200, 200, 1,
  ]);
});

it("keeps the last statuses when the server does not answer", async () => {
  show("ada");
  api.getBulkPresence.mockRejectedValueOnce(new Error("unavailable"));
  await refresh();
  expect(store.getState().presence.statuses.ada).toBe("away");
});

it("drops an answer for an organization the person has left", async () => {
  show("ada");
  answers({ ada: { status: ONLINE } });
  const running = refresh();
  store.dispatch({ type: "switch" });
  await running;
  expect(store.getState().presence.statuses.ada).toBe("away");
});
