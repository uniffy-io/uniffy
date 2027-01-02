import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { AppDispatch, RootState } from "@/app/store";
import {
  clearMentionStates,
  invalidateMentionState,
  setMentionState,
} from "@/components/mention/mentionStateEmitter";
import {
  onContentAccessChanged,
  type ContentAccessChange,
} from "@/features/notifications/contentAccessEmitter";
import {
  recoverNotifications,
  recoverStreamedContent,
} from "@/features/notifications/store/streamRecovery";
import { ContentType } from "@uniffy/proto/common/v1/common_pb";
import { AccessRequestState } from "@uniffy/proto/permissions/v1/permissions_pb";

const calls = vi.hoisted(() => ({
  resolved: [] as string[],
  domains: [] as string[],
  metadataCleared: 0,
}));

vi.mock("@/components/mention/useBatchedSubjectResolver", () => ({
  resolveUrnBatched: (urn: string, organizationId: string, options: { force: boolean }) => {
    calls.resolved.push(`${organizationId} ${urn} ${options.force}`);
    return Promise.resolve(null);
  },
}));
vi.mock("@/features/search/utils/urnMetadataCache", () => ({
  clearUrnMetadataCache: () => (calls.metadataCleared += 1),
}));
vi.mock("@/features/admin/api/adminApi", () => ({
  adminApi: {
    getUserDomainAdmins: () => Promise.resolve({ domains: calls.domains }),
  },
}));
vi.mock("@/features/auth/store/authSlice", () => ({
  setDomainAdminDomains: (domains: string[]) => ({ type: "domains", domains }),
}));
vi.mock("@/features/agents/store/agentsThunks", () => ({ fetchAgents: () => "agents" }));
vi.mock("@/features/files/store/filesSlice", () => ({ invalidateFileLists: () => "file lists" }));
vi.mock("@/features/files/store/filesTreeSlice", () => ({ fetchFilesTree: () => "file tree" }));
vi.mock("@/features/notes/store/notesThunks", () => ({
  syncNotesAccess: (ids: string[]) => ({ type: "note access", ids }),
}));
vi.mock("@/features/notes/store/notesTreeSlice", () => ({ refreshNotesTree: () => "note tree" }));
vi.mock("@/features/notifications/store/notificationsSlice", () => ({
  fetchNotifications: () => "feed",
  fetchUnreadCount: () => "unread count",
}));
vi.mock("@/features/presence/store/presenceThunks", () => ({ refreshPresence: () => "presence" }));
vi.mock("@/features/permissions", () => ({
  clearContentMembers: (content: unknown) => ({ type: "members", content }),
  fetchMyAccessRequestStatuses: (request: unknown) => ({ type: "requests", request }),
}));

const EMPTY = {
  auth: { currentOrganizationId: "org", user: { id: "me" } },
  notifications: { notifications: [], panelOpen: false },
  permissions: { byContent: {} },
  accessRequests: { byUrn: {} },
  notesTree: { viewerId: null },
  notes: { currentNoteId: null, notes: {} },
  files: { lists: {} },
  filesTree: { folders: {} },
  agents: { agents: {} },
  projects: { currentProjectId: null },
};

type Thunk = (dispatch: AppDispatch, getState: () => RootState) => unknown;

/** Runs a thunk against `state` and returns the plain actions it dispatched, in order. */
async function run(thunk: Thunk, state: object = EMPTY): Promise<unknown[]> {
  const actions: unknown[] = [];
  const dispatch = ((action: unknown) =>
    typeof action === "function"
      ? (action as Thunk)(dispatch, () => state as RootState)
      : actions.push(action)) as unknown as AppDispatch;
  thunk(dispatch, () => state as RootState);
  await Promise.resolve();
  await Promise.resolve();
  return actions;
}

let changes: ContentAccessChange[] = [];
let stop: () => void;

beforeEach(() => {
  calls.resolved = [];
  calls.domains = ["notes"];
  calls.metadataCleared = 0;
  changes = [];
  stop = onContentAccessChanged((change) => changes.push(change));
});

afterEach(() => {
  stop();
  clearMentionStates();
});

it("counts unread notifications, and loads the feed only where it is on hand", async () => {
  expect(await run(recoverNotifications())).toEqual(["unread count"]);
  const loaded = { ...EMPTY, notifications: { notifications: [{}], panelOpen: false } };
  expect(await run(recoverNotifications(), loaded)).toEqual(["feed"]);
  const open = { ...EMPTY, notifications: { notifications: [], panelOpen: true } };
  expect(await run(recoverNotifications(), open)).toEqual(["feed"]);
});

it("loads nothing a tab has not loaded before", async () => {
  expect(await run(recoverStreamedContent())).toEqual([
    "presence",
    { type: "domains", domains: ["notes"] },
  ]);
  expect(calls.resolved).toEqual([]);
});

it("reads everything again that access changes and mention patches keep current", async () => {
  const note = "urn:uniffy:content:NOTE:1";
  const gone = "urn:uniffy:content:NOTE:2";
  setMentionState(note, { urn: note });
  setMentionState(gone, { urn: gone });
  invalidateMentionState(gone);

  const actions = await run(recoverStreamedContent(), {
    ...EMPTY,
    permissions: { byContent: { [`${ContentType.NOTE}:n1`]: {}, [`${ContentType.FILE}:f1`]: {} } },
    accessRequests: {
      byUrn: {
        waiting: { requestedUrn: "waiting", state: AccessRequestState.PENDING },
        settled: { requestedUrn: "settled", state: AccessRequestState.APPROVED },
      },
    },
    notesTree: { viewerId: "me" },
    notes: { currentNoteId: "n1", notes: { n1: {} } },
    files: { lists: { all: {} } },
    agents: { agents: { a1: {} } },
    projects: { currentProjectId: "p1" },
  });

  expect(actions).toEqual([
    "presence",
    { type: "members", content: { contentType: ContentType.NOTE, contentId: "n1" } },
    { type: "members", content: { contentType: ContentType.FILE, contentId: "f1" } },
    { type: "requests", request: { requestedUrns: ["waiting"] } },
    "note tree",
    { type: "note access", ids: ["n1"] },
    "file lists",
    "file tree",
    "agents",
    { type: "domains", domains: ["notes"] },
  ]);
  expect(changes).toEqual([
    { contentType: ContentType.NOTE, contentId: "", action: "access_mode_changed" },
    { contentType: ContentType.FILE, contentId: "", action: "access_mode_changed" },
    { contentType: ContentType.PROJECT, contentId: "", action: "access_mode_changed" },
    { contentType: ContentType.PROJECT, contentId: "p1", action: "views_changed" },
  ]);
  expect(calls.resolved).toEqual([`org ${note} true`]);
  expect(calls.metadataCleared).toBe(1);
});

it("asks for at most a hundred request states at once", async () => {
  const byUrn = Object.fromEntries(
    Array.from({ length: 150 }, (_, index) => [
      `urn${index}`,
      { requestedUrn: `urn${index}`, state: AccessRequestState.PENDING },
    ]),
  );
  const actions = await run(recoverStreamedContent(), { ...EMPTY, accessRequests: { byUrn } });
  const sizes = actions
    .filter((action) => (action as { type?: string }).type === "requests")
    .map(
      (action) => (action as { request: { requestedUrns: string[] } }).request.requestedUrns.length,
    );
  expect(sizes).toEqual([100, 50]);
});

it("does not apply the admin domains of an organization the person has left", async () => {
  const state = { ...EMPTY, auth: { ...EMPTY.auth } };
  const running = run(recoverStreamedContent(), state);
  state.auth.currentOrganizationId = "other";
  expect(await running).toEqual(["presence"]);
});
