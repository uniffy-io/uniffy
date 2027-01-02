import { create } from "@bufbuild/protobuf";
import type { MessageInitShape } from "@bufbuild/protobuf";
import { Code, ConnectError } from "@connectrpc/connect";
import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  NotificationType,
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
  ["comments", ORG, ContentType.FILE, "f1"],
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

const later = () => vi.runAllTimersAsync();
const event = (eventType: EventType) => create(StreamNotificationsResponseSchema, { eventType });
const invalidated = () =>
  [...STREAMED, ...UNTOUCHED].filter((queryKey) => client.getQueryState(queryKey)?.isInvalidated);

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers();
  client = new QueryClient();
  for (const queryKey of [...STREAMED, ...UNTOUCHED]) client.setQueryData(queryKey, {});
});

// What waits for its read belongs to the module, so every test reads to its end.
afterEach(async () => {
  await later();
  vi.useRealTimers();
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

it("reads the lists of notes once when a folder was deleted elsewhere", async () => {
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
  await later();
  expect(read).toHaveBeenCalledTimes(5);
  expect(invalidated()).toEqual(inOrder([...STREAMED.slice(-3), ...EVERY_KIND]));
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
  async (contentType, contentId, page, lists) => {
    accessOf(contentType, contentId, "tasks_changed");
    await later();
    expect(invalidated()).toEqual([]);
    accessOf(contentType, contentId, "access_mode_changed");
    expect(invalidated()).toEqual(page);
    await later();
    expect(invalidated()).toEqual(inOrder([...page, ...lists, ...EVERY_KIND]));
  },
);

it("takes a deleted folder off the lists, although only its mentions are told", async () => {
  const told = (changes: Record<string, string>) =>
    streamed({
      eventType: EventType.MENTION_STATE_CHANGED,
      mentionStateChanged: { urn: "urn:uniffy:content:FOLDER:d1", changes },
    });
  told({ file_count: "3" });
  await later();
  expect(invalidated()).toEqual([]);
  told({ urn_status: "DELETED" });
  await later();
  expect(invalidated()).toEqual(inOrder([...FILES, ...EVERY_KIND]));
});

it("tells the lists when a page finds its item gone, and not when the server has a problem", async () => {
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
  await later();
  expect(invalidated()).toEqual([]);

  await open(["project", ORG, "gone"], Code.NotFound);
  await later();
  expect(invalidated()).toEqual(inOrder([["projects", ORG, "me"], ...EVERY_KIND]));

  client.setQueryData(["task", ORG, "gone"], { projectId: "p1" });
  await open(["task", ORG, "gone"], Code.PermissionDenied);
  expect(taskSetChanged).toHaveBeenCalledExactlyOnceWith(client, ORG, "p1");
  stop();
});

const changed = (contentType: ContentType, contentId: string) =>
  streamed({
    eventType: EventType.CONTENT_CHANGED,
    contentChanged: { contentType, contentId },
  });

it.each([
  [ContentType.CALENDAR_EVENT, "e1", [["event", ORG, "e1"], EVENTS, ...EVERY_KIND]],
  [ContentType.CALENDAR, "c1", [["calendars", ORG], EVENTS, ...EVERY_KIND]],
  [ContentType.PROJECT, "p1", [["project", ORG, "p1"], ["projects", ORG, "me"], ...EVERY_KIND]],
  [ContentType.FILE, "f1", [["file", ORG, "f1"], ...FILES, ...EVERY_KIND]],
  [ContentType.FOLDER, "d1", [...FILES, ...EVERY_KIND]],
  [ContentType.NOTE, "n1", [...STREAMED.slice(-3), ...EVERY_KIND]],
  // The feed of the project brings the lists of tasks.
  [ContentType.TASK, "t1", [["task", ORG, "t1"]]],
])(
  "reads the page and the lists of an item that changed once (%s)",
  async (type, contentId, expected) => {
    const read = vi.spyOn(client, "invalidateQueries");
    changed(type, contentId);
    changed(type, contentId);
    expect(invalidated()).toEqual([]);
    await later();
    expect(invalidated()).toEqual(inOrder(expected));
    const calls = read.mock.calls.length;
    changed(type, contentId);
    changed(type, contentId);
    await later();
    expect(read).toHaveBeenCalledTimes(2 * calls);
  },
);

it("reads the page of a day when its series changed, and of any event of a changed calendar", async () => {
  const day = ["event", ORG, "s1__occurrence__2026-01-05"];
  const editedDay = ["event", ORG, "s2__occurrence__2026-01-05"];
  const other = ["event", ORG, "e2"];
  client.setQueryData(day, { id: "s1", calendarId: "c1" });
  client.setQueryData(editedDay, { id: "row", recurrenceId: "s2", calendarId: "c2" });
  client.setQueryData(other, { id: "e2", calendarId: "c3" });
  const open = [day, editedDay, other];
  const readAgain = async (type: ContentType, contentId: string) => {
    for (const key of open) client.setQueryData(key, (data: object) => ({ ...data }));
    changed(type, contentId);
    await later();
    return open.filter((key) => client.getQueryState(key)?.isInvalidated);
  };
  expect(await readAgain(ContentType.CALENDAR_EVENT, "s1")).toEqual([day]);
  expect(await readAgain(ContentType.CALENDAR_EVENT, "s2")).toEqual([editedDay]);
  expect(await readAgain(ContentType.CALENDAR_EVENT, "row")).toEqual([editedDay]);
  expect(await readAgain(ContentType.CALENDAR, "c3")).toEqual([other]);
});

it("waits for the read under way before it reads for the events that came meanwhile", async () => {
  const answers: (() => void)[] = [];
  const release = new QueryObserver(client, {
    queryKey: ["file", ORG, "f1"],
    queryFn: () => new Promise((resolve) => answers.push(() => resolve({}))),
    staleTime: Infinity,
  }).subscribe(() => {});
  for (let index = 0; index < 5; index += 1) {
    changed(ContentType.FILE, "f1");
    await later();
  }
  expect(answers).toHaveLength(1);
  answers[0]();
  await later();
  expect(answers).toHaveLength(2);
  answers[1]();
  await later();
  expect(answers).toHaveLength(2);
  release();
});

it("shows the new name of a folder, which only its mentions are told", async () => {
  streamed({
    eventType: EventType.MENTION_STATE_CHANGED,
    mentionStateChanged: { urn: "urn:uniffy:content:FOLDER:d1", changes: { title: "Plans" } },
  });
  await later();
  expect(invalidated()).toEqual(inOrder([...FILES, ...EVERY_KIND]));
});

it("leaves an event alone that its mentions are told of as well", async () => {
  streamed({
    eventType: EventType.MENTION_STATE_CHANGED,
    mentionStateChanged: {
      urn: "urn:uniffy:content:CALENDAR_EVENT:e1",
      changes: { title: "Plan" },
    },
  });
  await later();
  expect(invalidated()).toEqual([]);
});

it.each([
  [ContentType.NOTE, [...STREAMED.slice(-3), ...EVERY_KIND]],
  [ContentType.FILE, [["file", ORG, "f1"], ...FILES, ...EVERY_KIND]],
  [ContentType.CALENDAR, [["event", ORG, "e1"], ["calendars", ORG], EVENTS, ...EVERY_KIND]],
  [
    ContentType.PROJECT,
    [["projects", ORG, "me"], ["project", ORG, "p1"], ["task", ORG, "t1"], ...EVERY_KIND],
  ],
])(
  "reads a whole kind once within five seconds when its defaults changed (%s)",
  async (type, expected) => {
    vi.spyOn(Math, "random").mockReturnValue(0.9);
    accessOf(type, "", "tasks_changed");
    accessOf(type, "", "access_mode_changed");
    accessOf(type, "", "access_mode_changed");
    await vi.advanceTimersByTimeAsync(4_500);
    expect(invalidated()).toEqual([]);
    expect(mentionStates.refresh).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(700);
    expect(invalidated()).toEqual(inOrder(expected));
    expect(mentionStates.refresh).toHaveBeenCalledTimes(1);
    expect(allTaskSetsChanged).toHaveBeenCalledTimes(type === ContentType.PROJECT ? 1 : 0);
    vi.mocked(Math.random).mockRestore();
  },
);

it("spreads the reads of many phones after a change of the defaults", async () => {
  vi.spyOn(Math, "random").mockReturnValue(0.1);
  accessOf(ContentType.FILE, "", "access_mode_changed");
  await vi.advanceTimersByTimeAsync(900);
  expect(invalidated()).toEqual(inOrder([["file", ORG, "f1"], ...FILES, ...EVERY_KIND]));
  vi.mocked(Math.random).mockRestore();
});

it("reads the comments of an item when the bell tells of one", async () => {
  const comments = ["comments", ORG, ContentType.NOTE, "n1"];
  const others = ["comments", ORG, ContentType.NOTE, "n2"];
  for (const key of [comments, others]) client.setQueryData(key, {});
  const told = (notificationType: NotificationType) =>
    streamed({
      eventType: EventType.NEW_NOTIFICATION,
      notification: { notificationType, sourceUrn: "urn:uniffy:content:NOTE:n1" },
    });
  told(NotificationType.CONTENT_SHARED);
  await later();
  expect(client.getQueryState(comments)?.isInvalidated).toBe(false);
  told(NotificationType.COMMENT_ADDED);
  await later();
  expect(client.getQueryState(comments)?.isInvalidated).toBe(true);
  expect(client.getQueryState(others)?.isInvalidated).toBe(false);
});
