import { create } from "@bufbuild/protobuf";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { UrnAvailability, UrnMetadataSchema } from "@uniffy/proto/search/v1/search_pb";
import type { UrnMetadata } from "@uniffy/proto/search/v1/search_pb";
import type { AccessRequest } from "@shared/mentions/mentionState";
import { createMentionStates } from "@shared/mentions/mentionStates";

const note = (id: string) => `urn:uniffy:content:NOTE:${id}`;
const NOTE = note("a");
const SERIES = "urn:uniffy:content:CALENDAR_EVENT:s1";
const DAY = `${SERIES}__occurrence__2027-01-12`;

let organization: string | null;
let online: boolean;
let answerAfter: Promise<void>;
const answers = new Map<string, UrnMetadata>();
const calls: string[][] = [];
const requests = vi.fn(async () => new Map<string, AccessRequest>());
let states: ReturnType<typeof createMentionStates>;

const open = (title: string, metadata: Record<string, string> = {}, url = "") =>
  create(UrnMetadataSchema, { availability: UrnAvailability.AVAILABLE, title, metadata, url });
const closed = () =>
  create(UrnMetadataSchema, { availability: UrnAvailability.RESTRICTED, canRequestAccess: true });
const settle = () => vi.advanceTimersByTimeAsync(100);

/** What a mention on screen does. Returns how often it was drawn again. */
function show(urn: string) {
  const drawn = vi.fn();
  return { drawn, hide: states.watch(urn, drawn) };
}

beforeEach(() => {
  vi.useFakeTimers();
  organization = "org";
  online = true;
  answerAfter = Promise.resolve();
  answers.clear();
  calls.length = 0;
  requests.mockReset().mockResolvedValue(new Map());
  states = createMentionStates({
    organizationId: () => organization,
    isOnline: () => online,
    requests,
    resolve: async (_, urns) => {
      calls.push(urns);
      await answerAfter;
      if (!online) throw new Error("no network");
      return Object.fromEntries(
        urns.flatMap((urn) => [[urn, answers.get(urn)!]]).filter(([, v]) => v),
      );
    },
  });
});

afterEach(() => vi.useRealTimers());

it("asks for mentions that appear together in calls of one hundred, each once", async () => {
  for (let i = 0; i < 150; i++) {
    answers.set(note(`${i}`), open(`Note ${i}`));
    show(note(`${i}`));
    show(note(`${i}`));
  }
  await settle();
  expect(calls.map((urns) => urns.length)).toEqual([100, 50]);
  expect(states.get(note("149"))?.title).toBe("Note 149");
});

it("keeps an answer for a mention that comes back, and drops one that was scrolled past", async () => {
  answers.set(NOTE, open("Plan"));
  show(NOTE).hide();
  await settle();
  expect(calls).toEqual([]);

  const { hide } = show(NOTE);
  await settle();
  hide();
  show(NOTE);
  await settle();
  expect(calls).toHaveLength(1);
});

it("draws only the mentions of the item that changed", async () => {
  answers.set(NOTE, open("Plan"));
  answers.set(note("b"), open("Other"));
  const first = show(NOTE);
  const second = show(note("b"));
  await settle();
  first.drawn.mockClear();
  second.drawn.mockClear();

  states.patch(NOTE, { title: "New plan" });
  states.patch(NOTE, { title: "New plan" });
  expect(states.get(NOTE)?.title).toBe("New plan");
  expect(first.drawn).toHaveBeenCalledTimes(1);
  expect(second.drawn).not.toHaveBeenCalled();
});

it("forgets everything about a deleted item, and asks when facts of it arrive again", async () => {
  answers.set(NOTE, open("Plan"));
  show(NOTE);
  await settle();
  states.patch(NOTE, { urn_status: "DELETED" });
  expect(states.get(NOTE)).toEqual({ availability: "deleted" });

  states.patch(NOTE, { title: "Plan" });
  await settle();
  expect(states.get(NOTE)?.title).toBe("Plan");
  expect(calls).toHaveLength(2);
});

it("asks again when a change overtakes the answer", async () => {
  const slow = Promise.withResolvers<void>();
  answers.set(NOTE, open("Old"));
  answerAfter = slow.promise;
  show(NOTE);
  await settle();
  states.patch(NOTE, { title: "New" });
  answerAfter = Promise.resolve();
  slow.resolve();
  await vi.advanceTimersByTimeAsync(1);
  answers.set(NOTE, open("New"));
  await settle();
  expect(states.get(NOTE)?.title).toBe("New");
  expect(calls).toHaveLength(2);
});

it("keeps the last answer without a network and asks again when told", async () => {
  answers.set(NOTE, open("Plan"));
  show(NOTE);
  await settle();
  online = false;
  states.refresh();
  show(note("b"));
  await settle();
  expect(states.get(NOTE)?.title).toBe("Plan");
  expect(states.get(note("b"))).toBeUndefined();

  online = true;
  answers.set(NOTE, open("Plan 2"));
  answers.set(note("b"), open("B"));
  states.refresh();
  await settle();
  expect(states.get(NOTE)?.title).toBe("Plan 2");
  expect(states.get(note("b"))?.title).toBe("B");
});

it("tries an item without an answer again by itself, later each time", async () => {
  show(NOTE);
  await settle();
  expect(states.get(NOTE)).toEqual({ availability: "unavailable" });
  await vi.advanceTimersByTimeAsync(4_100);
  expect(calls).toHaveLength(2);
  await vi.advanceTimersByTimeAsync(10_000);
  expect(calls).toHaveLength(2);
  answers.set(NOTE, open("Plan"));
  await vi.advanceTimersByTimeAsync(6_000);
  expect(states.get(NOTE)?.title).toBe("Plan");
  await vi.advanceTimersByTimeAsync(600_000);
  expect(calls).toHaveLength(3);
});

it("shows nothing of one organization in the next", async () => {
  answers.set(NOTE, open("Secret"));
  const { drawn } = show(NOTE);
  await settle();
  drawn.mockClear();
  answers.set(NOTE, create(UrnMetadataSchema, { availability: UrnAvailability.DELETED }));
  states.refresh();
  await vi.advanceTimersByTimeAsync(40);
  organization = "other";
  states.reset();
  expect(states.get(NOTE)).toBeUndefined();
  expect(drawn).toHaveBeenCalled();
  await settle();
  expect(states.get(NOTE)).toEqual({ availability: "deleted" });
});

it("knows the own request for a closed item, and opens the item when it is approved", async () => {
  answers.set(NOTE, closed());
  requests.mockResolvedValue(new Map([[NOTE, { state: "pending" }]]));
  show(NOTE);
  await settle();
  expect(states.get(NOTE)).toEqual({
    availability: "restricted",
    canRequestAccess: true,
    request: { state: "pending" },
  });

  states.requested(NOTE, { state: "approved" });
  await vi.advanceTimersByTimeAsync(300);
  expect(states.get(NOTE)?.availability).toBe("restricted");
  answers.set(NOTE, open("Plan"));
  await vi.advanceTimersByTimeAsync(300);
  expect(states.get(NOTE)?.title).toBe("Plan");
  const asked = calls.length;
  await vi.advanceTimersByTimeAsync(20_000);
  expect(calls).toHaveLength(asked);
});

it("asks about the days of a series when the series or the edited day changes", async () => {
  answers.set(DAY, open("Sync", { start_time: "2027-01-12T09:00:00Z" }, "/calendar?event=d9"));
  show(DAY);
  await settle();
  states.patch(SERIES, { start_time: "2027-01-05T10:00:00Z" });
  await settle();
  states.patch("urn:uniffy:content:CALENDAR_EVENT:d9", { title: "Moved" });
  await settle();
  states.patch("urn:uniffy:content:CALENDAR_EVENT:other", { title: "Else" });
  await settle();
  expect(calls).toEqual([[DAY], [DAY], [DAY]]);
});

it("gathers what appears while a question is on its way", async () => {
  const slow = Promise.withResolvers<void>();
  for (const id of ["a", "b", "c"]) answers.set(note(id), open(id));
  answerAfter = slow.promise;
  show(note("a"));
  await settle();
  show(note("b"));
  await settle();
  show(note("c"));
  await settle();
  expect(calls).toHaveLength(1);
  slow.resolve();
  await settle();
  expect(calls).toEqual([[note("a")], [note("b"), note("c")]]);

  answerAfter = new Promise(() => {});
  show(note("d"));
  await settle();
  show(note("e"));
  await vi.advanceTimersByTimeAsync(1_000);
  expect(calls).toHaveLength(4);
});

it("asks for the facts that the stream leaves out", async () => {
  const TASK = "urn:uniffy:content:TASK:t1";
  answers.set(TASK, open("Sign in", { assignee_ids: "a", assignee_name: "Alice" }));
  answers.set(SERIES, open("Review"));
  show(TASK);
  show(SERIES);
  await settle();
  calls.length = 0;

  states.patch(TASK, { title: "Sign up", assignee_ids: "a" });
  await settle();
  expect(calls).toEqual([]);

  answers.set(TASK, open("Sign up", { assignee_ids: "b", assignee_name: "Bob" }));
  answers.set(SERIES, open("Review", { channel_id: "c1" }));
  states.patch(TASK, { assignee_ids: "b" });
  states.patch(SERIES, { title: "Review" });
  await settle();
  expect(calls).toEqual([[TASK, SERIES]]);
  expect(states.get(TASK)?.assigneeName).toBe("Bob");
  expect(states.get(SERIES)?.channelId).toBe("c1");
});
