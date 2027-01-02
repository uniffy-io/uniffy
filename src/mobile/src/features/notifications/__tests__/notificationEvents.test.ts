import { create } from "@bufbuild/protobuf";
import type { MessageInitShape } from "@bufbuild/protobuf";
import { Code, ConnectError } from "@connectrpc/connect";
import { QueryClient } from "@tanstack/react-query";
import { beforeEach, expect, it, vi } from "vitest";
import {
  StreamNotificationsResponseSchema,
  StreamNotificationsResponse_EventType as EventType,
} from "@uniffy/proto/notifications/v1/notifications_pb";
import { ContentType } from "@uniffy/proto/common/v1/common_pb";
import { AccessRequestState } from "@uniffy/proto/permissions/v1/permissions_pb";
import { syncStorageSeeds } from "@core/auth/storageKey";
import { followGoneItems } from "@features/notifications/itemLists";
import { followNotificationEvents } from "@features/notifications/notificationEvents";
import { allTaskSetsChanged, taskSetChanged } from "@features/projects/taskSetSync";
import { mentionStates } from "@shared/mentions/mentionStore";

vi.mock("@core/auth/storageKey", () => ({ syncStorageSeeds: vi.fn(async () => undefined) }));
vi.mock("@shared/mentions/mentionStore", () => ({
  mentionStates: { patch: vi.fn(), refresh: vi.fn(), requested: vi.fn() },
}));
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
  ["file", ORG, "f1"],
  ["events-range", ORG, "2026-01-05", "2026-01-12"],
  ["calendars", ORG],
  ["files", ORG, "me", "folder"],
  ["files-tree", ORG, true],
  ["recent-items", ORG, []],
  ["bookmark-items", ORG, []],
  ["projects", ORG, "me"],
  ["project", ORG, "p1"],
  ["task", ORG, "t1"],
  ["event", ORG, "e1"],
  ["note", ORG, "n1"],
  ["notes", ORG, "recent", 10],
  ["notes-tree", ORG, "me", "roots", "personal"],
];
const UNTOUCHED = [
  ["notifications", "feed", "other", false],
  ["timer", "other"],
  ["project", "other", "p1"],
  ["notes", "other", "recent", 10],
  ["note", "other", "n1"],
  ["event", "other", "e1"],
];

const EVERY_KIND = [
  ["recent-items", ORG, []],
  ["bookmark-items", ORG, []],
];
const EVENTS = ["events-range", ORG, "2026-01-05", "2026-01-12"];
const FILES = [
  ["files", ORG, "me", "folder"],
  ["files-tree", ORG, true],
];

const inOrder = (queryKeys: unknown[][]) =>
  STREAMED.filter((key) => queryKeys.some((other) => String(other) === String(key)));

let client: QueryClient;

const event = (eventType: EventType) => create(StreamNotificationsResponseSchema, { eventType });
const invalidated = () =>
  [...STREAMED, ...UNTOUCHED].filter((queryKey) => client.getQueryState(queryKey)?.isInvalidated);

beforeEach(() => {
  vi.clearAllMocks();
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

const streamed = (init: MessageInitShape<typeof StreamNotificationsResponseSchema>) =>
  followNotificationEvents(ORG, client).apply(create(StreamNotificationsResponseSchema, init));

it("hands the changes of an item to its mentions", () => {
  const urn = "urn:uniffy:content:NOTE:n1";
  streamed({
    eventType: EventType.MENTION_STATE_CHANGED,
    mentionStateChanged: { urn, changes: { title: "Plan" } },
  });
  expect(mentionStates.patch).toHaveBeenCalledExactlyOnceWith(urn, { title: "Plan" });

  streamed({
    eventType: EventType.ACCESS_REQUEST_CHANGED,
    accessRequestChanged: { requestedUrn: urn, state: AccessRequestState.DENIED },
  });
  expect(mentionStates.requested).toHaveBeenCalledExactlyOnceWith(urn, { state: "denied" });
});

it("reads the lists of notes once when a folder was deleted elsewhere", () => {
  vi.useFakeTimers();
  const read = vi.spyOn(client, "invalidateQueries");
  const changed = (contentType: ContentType, action: string) =>
    streamed({
      eventType: EventType.CONTENT_ACCESS_CHANGED,
      contentAccessChanged: { contentType, contentId: "n1", action },
    });
  changed(ContentType.NOTE, "revoked");
  changed(ContentType.NOTE, "revoked");
  // The open note tells at once what the person may still do.
  expect(invalidated()).toEqual([["note", ORG, "n1"]]);
  read.mockClear();
  vi.runAllTimers();
  expect(read).toHaveBeenCalledTimes(5);
  expect(invalidated()).toEqual(inOrder([...STREAMED.slice(-3), ...EVERY_KIND]));
  vi.useRealTimers();
});

it("leaves other notes alone when the access of one moved", () => {
  const other = ["note", ORG, "n2"];
  client.setQueryData(other, {});
  streamed({
    eventType: EventType.CONTENT_ACCESS_CHANGED,
    contentAccessChanged: { contentType: ContentType.NOTE, contentId: "n1", action: "granted" },
  });
  expect(client.getQueryState(["note", ORG, "n1"])?.isInvalidated).toBe(true);
  expect(client.getQueryState(other)?.isInvalidated).toBe(false);
});

it("asks about mentions again after a gap and when access has moved", () => {
  const accessChanged = (action: string) =>
    streamed({
      eventType: EventType.CONTENT_ACCESS_CHANGED,
      contentAccessChanged: { contentType: ContentType.NOTE, contentId: "n1", action },
    });
  accessChanged("views_changed");
  accessChanged("tasks_changed");
  expect(mentionStates.refresh).not.toHaveBeenCalled();
  accessChanged("revoked");
  expect(mentionStates.refresh).toHaveBeenCalledTimes(1);

  const events = followNotificationEvents(ORG, client);
  events.apply(event(EventType.READY));
  expect(mentionStates.refresh).toHaveBeenCalledTimes(1);
  events.apply(event(EventType.READY));
  expect(mentionStates.refresh).toHaveBeenCalledTimes(2);
});

const accessOf = (contentType: ContentType, contentId: string, action: string) =>
  streamed({
    eventType: EventType.CONTENT_ACCESS_CHANGED,
    contentAccessChanged: { contentType, contentId, action },
  });
it.each([
  [
    ContentType.PROJECT,
    "p1",
    [
      ["project", ORG, "p1"],
      ["task", ORG, "t1"],
    ],
    [["projects", ORG, "me"]],
  ],
  [ContentType.CALENDAR, "c1", [["event", ORG, "e1"]], [["calendars", ORG], EVENTS]],
  [ContentType.CALENDAR_EVENT, "e1", [["event", ORG, "e1"]], [EVENTS]],
  [ContentType.FILE, "f1", [["file", ORG, "f1"]], FILES],
  [ContentType.FOLDER, "d1", [], FILES],
])(
  "asks at once about the open page and a moment later about the lists (%s)",
  (contentType, contentId, page, lists) => {
    vi.useFakeTimers();
    accessOf(contentType, contentId, "tasks_changed");
    vi.runAllTimers();
    expect(invalidated()).toEqual([]);
    accessOf(contentType, contentId, "access_mode_changed");
    expect(invalidated()).toEqual(page);
    vi.runAllTimers();
    expect(invalidated()).toEqual(inOrder([...page, ...lists, ...EVERY_KIND]));
    vi.useRealTimers();
  },
);

it("takes a deleted folder off the lists, although only its mentions are told", () => {
  vi.useFakeTimers();
  const told = (changes: Record<string, string>) =>
    streamed({
      eventType: EventType.MENTION_STATE_CHANGED,
      mentionStateChanged: { urn: "urn:uniffy:content:FOLDER:d1", changes },
    });
  told({ title: "Plans" });
  vi.runAllTimers();
  expect(invalidated()).toEqual([]);
  told({ urn_status: "DELETED" });
  vi.runAllTimers();
  expect(invalidated()).toEqual(inOrder([...FILES, ...EVERY_KIND]));
  vi.useRealTimers();
});

it("tells the lists when a page finds its item gone, and not when the server has a problem", async () => {
  vi.useFakeTimers();
  const stop = followGoneItems(client, ORG);
  const open = (queryKey: unknown[], code: Code) =>
    client
      .fetchQuery({
        queryKey,
        retry: false,
        staleTime: 0,
        queryFn: () => Promise.reject(new ConnectError("no", code)),
      })
      .catch(() => {});

  await open(["note", ORG, "gone"], Code.Unavailable);
  await open(["project", "other", "gone"], Code.NotFound);
  vi.runAllTimers();
  expect(invalidated()).toEqual([]);

  await open(["project", ORG, "gone"], Code.NotFound);
  vi.runAllTimers();
  expect(invalidated()).toEqual(inOrder([["projects", ORG, "me"], ...EVERY_KIND]));

  client.setQueryData(["task", ORG, "gone"], { projectId: "p1" });
  await open(["task", ORG, "gone"], Code.PermissionDenied);
  expect(taskSetChanged).toHaveBeenCalledExactlyOnceWith(client, ORG, "p1");
  stop();
  vi.useRealTimers();
});
