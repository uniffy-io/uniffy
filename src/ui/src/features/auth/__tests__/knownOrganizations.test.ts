import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  findLeftOrganizations,
  forgetOrganization,
} from "@/features/auth/store/knownOrganizations";

/** The list as the server answers it to a request sent now. */
const list = (userId: string, ids: string[]) => findLeftOrganizations(userId, ids, Date.now());

beforeEach(() => {
  vi.useFakeTimers({ now: 1_000 });
  const stored = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => void stored.set(key, value),
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("names an organization that dropped off the list until it is cleaned up, for its user only", () => {
  expect(list("alice", ["org-1", "org-2"])).toEqual([]);
  expect(list("bob", ["org-1"])).toEqual([]);
  vi.advanceTimersByTime(1);
  expect(list("alice", ["org-2", "org-3"])).toEqual(["org-1"]);
  vi.advanceTimersByTime(1);
  expect(list("alice", ["org-2", "org-3"])).toEqual(["org-1"]);
  forgetOrganization("alice", "org-1");
  expect(list("alice", ["org-2", "org-3"])).toEqual([]);
});

it("does not take an answer older than what another tab saw for a loss", () => {
  const askedAt = Date.now();
  vi.advanceTimersByTime(5);
  expect(list("alice", ["org-1", "joined"])).toEqual([]);
  expect(findLeftOrganizations("alice", ["org-1"], askedAt)).toEqual([]);
  vi.advanceTimersByTime(5);
  expect(list("alice", ["org-1"])).toEqual(["joined"]);
});

it("treats an unreadable record as empty", () => {
  localStorage.setItem("uniffy:known-orgs:alice", "{");
  expect(list("alice", ["org-1"])).toEqual([]);
});
