import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ContentType } from "@uniffy/proto/common/v1/common_pb";
import {
  emitContentAccessChanged,
  type ContentAccessChange,
} from "@/features/notifications/contentAccessEmitter";
import { useReturningNote } from "@/features/notes/hooks/useReturningNote";

const harness = vi.hoisted(() => ({
  effects: [] as Array<() => void | (() => void)>,
  dispatch: vi.fn(),
}));

vi.mock("react", () => ({
  useRef: (current: unknown) => ({ current }),
  useEffect: (effect: () => void | (() => void)) => harness.effects.push(effect),
}));
vi.mock("@/app/hooks", () => ({ useAppDispatch: () => harness.dispatch }));
vi.mock("@/features/notes/store/notesThunks", () => ({ prefetchNote: (id: string) => id }));

let cleanups: Array<() => void> = [];

function readsAfter(lostNoteId: string | undefined, change: Partial<ContentAccessChange>) {
  harness.effects = [];
  // React lifecycle is mocked for this test harness.
  // eslint-disable-next-line react-hooks/rules-of-hooks
  useReturningNote(lostNoteId);
  cleanups = harness.effects.flatMap((effect) => effect() ?? []);
  emitContentAccessChanged({
    contentType: ContentType.NOTE,
    contentId: "lost",
    action: "granted",
    ...change,
  });
  vi.advanceTimersByTime(500);
  return harness.dispatch.mock.calls.flat();
}

beforeEach(() => {
  vi.useFakeTimers();
  harness.dispatch.mockClear();
});

afterEach(() => {
  cleanups.splice(0).forEach((cleanup) => cleanup());
  vi.useRealTimers();
});

it.each<[string, Partial<ContentAccessChange>]>([
  ["a grant of the note", {}],
  ["another access mode of the note", { action: "access_mode_changed" }],
  ["a change of the default for notes", { contentId: "", action: "access_mode_changed" }],
])("reads a lost note again after %s", (_, change) => {
  expect(readsAfter("lost", change)).toEqual(["lost"]);
});

it.each<[string, string | undefined, Partial<ContentAccessChange>]>([
  ["the note was revoked", "lost", { action: "revoked" }],
  ["another note changed", "lost", { contentId: "other" }],
  ["no note on screen is lost", undefined, { contentId: "" }],
])("reads nothing when %s", (_, lostNoteId, change) => {
  expect(readsAfter(lostNoteId, change)).toEqual([]);
});
