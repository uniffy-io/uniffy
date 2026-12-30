import { create } from "@bufbuild/protobuf";
import { QueryClient } from "@tanstack/react-query";
import { beforeEach, expect, it, vi } from "vitest";
import {
  StreamNotificationsResponseSchema,
  StreamNotificationsResponse_EventType as EventType,
} from "@uniffy/proto/notifications/v1/notifications_pb";
import { syncStorageSeeds } from "@core/auth/storageKey";
import { followNotificationEvents } from "@features/notifications/notificationEvents";
import { allTaskSetsChanged } from "@features/projects/taskSetSync";

vi.mock("@core/auth/storageKey", () => ({ syncStorageSeeds: vi.fn(async () => undefined) }));
vi.mock("@features/projects/taskSetSync", () => ({
  allTaskSetsChanged: vi.fn(),
  dropTaskSet: vi.fn(),
  taskSetChanged: vi.fn(),
}));

const ORG = "org";
const STREAMED = [
  ["notifications", "feed", ORG, false],
  ["notifications", "unread-count", ORG],
  ["timer", ORG],
  ["my-week", ORG, "me", "2026-01-05", "2026-01-11"],
  ["presence", ORG, "ada,ben"],
  ["projects", ORG, "me"],
  ["project", ORG, "p1"],
];
const UNTOUCHED = [
  ["notifications", "feed", "other", false],
  ["timer", "other"],
  ["project", "other", "p1"],
  ["notes", ORG, "recent", 10],
];

let client: QueryClient;

const event = (eventType: EventType) => create(StreamNotificationsResponseSchema, { eventType });
const invalidated = () =>
  [...STREAMED, ...UNTOUCHED].filter((queryKey) => client.getQueryState(queryKey)?.isInvalidated);

beforeEach(() => {
  vi.mocked(allTaskSetsChanged).mockClear();
  client = new QueryClient();
  for (const queryKey of [...STREAMED, ...UNTOUCHED]) client.setQueryData(queryKey, {});
});

it("reads nothing again when the stream opens for the first time", () => {
  const events = followNotificationEvents(ORG, client);
  events.apply(event(EventType.READY));
  events.apply(event(EventType.HEARTBEAT));

  expect(invalidated()).toEqual([]);
  expect(allTaskSetsChanged).not.toHaveBeenCalled();
});

it("reads everything its events carry again on a READY in the middle of a stream", () => {
  const events = followNotificationEvents(ORG, client);
  events.apply(event(EventType.READY));
  events.apply(event(EventType.READY));

  expect(invalidated()).toEqual(STREAMED);
  expect(allTaskSetsChanged).toHaveBeenCalledExactlyOnceWith(client, ORG);
});

it("waits for the READY of the next stream after a disconnect", () => {
  const events = followNotificationEvents(ORG, client);
  events.disconnected();
  events.apply(event(EventType.HEARTBEAT));
  expect(invalidated()).toEqual([]);

  events.apply(event(EventType.READY));

  expect(invalidated()).toEqual(STREAMED);
  expect(allTaskSetsChanged).toHaveBeenCalledOnce();
});

it("changes only the notification queries for a new notification", () => {
  const events = followNotificationEvents(ORG, client);
  events.apply(event(EventType.NEW_NOTIFICATION));

  expect(invalidated()).toEqual(STREAMED.slice(0, 2));
});

it("checks the storage key when it changed, or may have changed before a READY", () => {
  vi.mocked(syncStorageSeeds).mockClear();
  const events = followNotificationEvents(ORG, new QueryClient());
  const ready = create(StreamNotificationsResponseSchema, { eventType: EventType.READY });
  events.apply(ready);
  expect(syncStorageSeeds).toHaveBeenCalledTimes(1);
  events.apply(
    create(StreamNotificationsResponseSchema, { eventType: EventType.STORAGE_KEY_CHANGED }),
  );
  expect(syncStorageSeeds).toHaveBeenCalledTimes(2);
});
