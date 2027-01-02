import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { emitAuthBoundary } from "@core/auth/sessionEvents";
import { keepLiveText, newestText } from "@shared/realtime/liveTexts";

const DOC = "TASK:one";
const MINUTE = 60_000;

beforeEach(() => {
  vi.useFakeTimers({ now: 1_000_000 });
});
afterEach(() => {
  emitAuthBoundary(null);
  vi.useRealTimers();
});

it("shows the answer of the server as long as there was no live document", () => {
  expect(newestText(DOC, "stored", Date.now())).toBe("stored");
});

it("keeps the live text when a late answer brings the one from before it", () => {
  keepLiveText(DOC, "typed", "stored");
  expect(newestText(DOC, "stored", Date.now() + 10 * MINUTE)).toBe("typed");
});

it("keeps the live text until the server had the time to save it", () => {
  keepLiveText(DOC, "typed to the end", "stored");
  expect(newestText(DOC, "typed to", Date.now() + 5_000)).toBe("typed to the end");
});

it("shows what somebody wrote after the live document was closed", () => {
  keepLiveText(DOC, "typed", "stored");
  expect(newestText(DOC, "typed, and more", Date.now() + MINUTE)).toBe("typed, and more");
});

it("keeps the texts of documents apart, and none for the next session", () => {
  keepLiveText(DOC, "typed", "stored");
  expect(newestText("CALENDAR_EVENT:one", "stored", Date.now())).toBe("stored");
  emitAuthBoundary("another organization");
  expect(newestText(DOC, "stored", Date.now())).toBe("stored");
});
