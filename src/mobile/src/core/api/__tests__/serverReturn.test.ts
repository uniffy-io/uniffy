import { Code, ConnectError, createClient } from "@connectrpc/connect";
import { createConnectTransport } from "@connectrpc/connect-web";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { NotificationsService } from "@uniffy/proto/notifications/v1/notifications_pb";

type Answer = () => Promise<Response>;

/** A phone ends a call without naming a reason, neither for its deadline nor for its caller. */
const hangs = (_url: unknown, init?: RequestInit) =>
  new Promise<Response>((_resolve, reject) => {
    init?.signal?.addEventListener("abort", () =>
      reject(Object.assign(new Error("Aborted"), { name: "AbortError" })),
    );
  });
const answers: Answer = async () =>
  new Response(new Uint8Array(), { headers: { "content-type": "application/proto" } });
const refuses =
  (status: number, code: string): Answer =>
  async () =>
    new Response(JSON.stringify({ code }), {
      status,
      headers: { "content-type": "application/json" },
    });
const fails: Answer = async () => {
  throw new TypeError("Network request failed");
};

let fetch: typeof globalThis.fetch;
const told = vi.fn();
let call: (signal?: AbortSignal) => Promise<unknown>;

beforeEach(async () => {
  vi.resetModules();
  vi.useFakeTimers();
  told.mockClear();
  const { onServerReturn, watchServer } = await import("@core/api/serverReturn");
  onServerReturn(told);
  const client = createClient(
    NotificationsService,
    createConnectTransport({
      baseUrl: "http://server",
      useBinaryFormat: true,
      interceptors: [watchServer],
      fetch: (...request) => fetch(...request),
      defaultTimeoutMs: 10_000,
    }),
  );
  call = (signal) =>
    client.getUnreadCount({ organizationId: "org" }, { signal }).catch((error: unknown) => error);
});
afterEach(() => vi.useRealTimers());

async function ask(how: typeof globalThis.fetch | Answer, signal?: AbortSignal) {
  fetch = how as typeof globalThis.fetch;
  const asked = call(signal);
  await vi.advanceTimersByTimeAsync(10_000);
  return asked;
}

it.each([
  ["a call that ran out of time", hangs],
  ["a request the network lost", fails],
  ["a server that was down", refuses(503, "unavailable")],
])("tells of the first answer after %s", async (_name, silence) => {
  await ask(answers);
  expect(await ask(silence)).toBeInstanceOf(ConnectError);
  await ask(silence);
  expect(told).not.toHaveBeenCalled();
  await ask(answers);
  expect(told).toHaveBeenCalledTimes(1);
  await ask(answers);
  expect(told).toHaveBeenCalledTimes(1);
});

it("counts a refusal as an answer", async () => {
  expect(await ask(refuses(404, "not_found"))).toMatchObject({ code: Code.NotFound });
  await ask(answers);
  expect(told).not.toHaveBeenCalled();
  await ask(fails);
  await ask(refuses(404, "not_found"));
  expect(told).toHaveBeenCalledTimes(1);
});

it("does not take a call its caller gave up for a silent server", async () => {
  const left = new AbortController();
  setTimeout(() => left.abort(), 500);
  await ask(hangs, left.signal);
  await ask(answers);
  expect(told).not.toHaveBeenCalled();
});

it("tells at most twice a minute while one call is never answered", async () => {
  vi.setSystemTime(1_000_000);
  for (let index = 0; index < 6; index += 1) {
    await ask(hangs);
    await ask(answers);
  }
  expect(told.mock.calls.length).toBeLessThanOrEqual(4);
  expect(told.mock.calls.length).toBeGreaterThanOrEqual(3);
});
