import { beforeEach, expect, it, vi } from "vitest";
import type { RootState } from "@/app/store";
import {
  discardPendingSends,
  resolvePendingSend,
  restorePendingSends,
} from "@/features/chat/store/chatThunks";
import { preparePendingSend } from "@/features/chat/utils/pendingSends";

const server = vi.hoisted(() => ({ sendMessage: vi.fn() }));
vi.mock("@/features/chat/api/chatApi", () => ({ chatApi: server }));

const state = {
  auth: { currentOrganizationId: "org", user: { id: "user" } },
  chatDrafts: { byKey: {} },
  chatChannels: { revisionsById: {} },
} as unknown as RootState;
const getState = () => state;
type Thunk = (dispatch: unknown, getState: unknown, extra: undefined) => unknown;
const dispatch = vi.fn((action: unknown): unknown =>
  typeof action === "function" ? (action as Thunk)(dispatch, getState, undefined) : action,
);
const run = (thunk: unknown) => dispatch(thunk) as Promise<unknown>;
const sent = () => server.sendMessage.mock.calls.map(([request]) => request.content);

/** Restores three messages of an earlier attempt while the server holds back its first answer. */
async function restoreSlowly(test: string) {
  for (const content of ["one", "two", "three"])
    await preparePendingSend("user", "org", {
      channelId: "ch",
      content,
      clientMessageId: `${test}-${content}`,
    });
  let answer!: (reason: Error) => void;
  server.sendMessage
    .mockReset()
    .mockReturnValueOnce(new Promise((_resolve, reject) => (answer = reject)))
    .mockRejectedValue(new Error("offline"));
  const restoring = run(restorePendingSends());
  await vi.waitFor(() => expect(sent()).toEqual(["one"]));
  return () => {
    answer(new Error("offline"));
    return restoring;
  };
}

beforeEach(() => void dispatch.mockClear());

it("does not send a message discarded while the ones before it went out", async () => {
  const finish = await restoreSlowly("discard");
  await run(resolvePendingSend({ clientMessageId: "discard-two", channelId: "ch", discard: true }));
  await finish();
  expect(sent()).toEqual(["one", "three"]);
  await run(discardPendingSends());
});

it("stops when the user gives up every unsent message", async () => {
  const finish = await restoreSlowly("clear");
  await run(discardPendingSends());
  await finish();
  expect(sent()).toEqual(["one"]);
});
