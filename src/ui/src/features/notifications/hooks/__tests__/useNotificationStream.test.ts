import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { StreamNotificationsResponse_EventType as EventType } from "@uniffy/proto/notifications/v1/notifications_pb";
import { ContentType } from "@uniffy/proto/common/v1/common_pb";
import { onContentAccessChanged } from "@/features/notifications/contentAccessEmitter";
import { onContentChanged } from "@/features/notifications/contentChangedEmitter";
import { useNotificationStream } from "@/features/notifications/hooks/useNotificationStream";

const lab = vi.hoisted(() => ({
  effects: [] as Array<() => void | (() => void)>,
  dispatched: [] as string[],
  visible: true,
  state: {
    auth: { currentOrganizationId: "org", user: { id: "me" }, isAuthenticated: true },
  },
}));

vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  useRef: (current: unknown) => ({ current }),
  useEffect: (effect: () => void | (() => void)) => lab.effects.push(effect),
}));
vi.mock("@/app/hooks", () => ({
  useAppDispatch: () => (action: string) => lab.dispatched.push(action),
  useAppSelector: (select: (state: unknown) => unknown) => select(lab.state),
}));
vi.mock("@/features/presence/hooks/usePresence", () => ({ usePresence: () => "online" }));
vi.mock("@/shared/utils/documentVisibility", () => ({ isDocumentVisible: () => lab.visible }));
vi.mock("@/features/projects/store/timeThunks", () => ({ fetchActiveTimer: () => "timer" }));
vi.mock("@/features/notifications/store/streamRecovery", () => ({
  recoverNotifications: () => "notifications",
  recoverStreamedContent: () => "content",
  refreshDomainAdminDomains: () => "domains",
  refreshLoadedFiles: () => "files",
}));
vi.mock("@/features/notifications/api/notificationsApi", () => ({
  notificationsApi: {
    streamNotifications: (_: unknown, options: { signal: AbortSignal }) =>
      openStream(options.signal),
  },
}));

type Step = { eventType: EventType; contentAccessChanged?: object } | Error | "end";

/** One attempt of the client to follow the stream; the test plays the server. */
class Attempt {
  private steps: Step[] = [];
  private wake: (() => void) | null = null;

  constructor(readonly signal: AbortSignal) {
    signal.addEventListener("abort", () => this.wake?.());
  }

  async play(...steps: Step[]) {
    this.steps.push(...steps);
    this.wake?.();
    await vi.advanceTimersByTimeAsync(0);
  }

  async *events() {
    while (true) {
      this.signal.throwIfAborted();
      const step = this.steps.shift();
      if (step === undefined) {
        await new Promise<void>((resolve) => (this.wake = resolve));
      } else if (step === "end") {
        return;
      } else if (step instanceof Error) {
        throw step;
      } else {
        yield step;
      }
    }
  }
}

let attempts: Attempt[] = [];
let cleanups: Array<() => void> = [];
const listeners = new Map<string, Set<() => void>>();

function openStream(signal: AbortSignal) {
  attempts.push(new Attempt(signal));
  return attempts[attempts.length - 1].events();
}

const ready = { eventType: EventType.READY };
const heartbeat = { eventType: EventType.HEARTBEAT };

const target = {
  addEventListener: (type: string, listener: () => void) =>
    listeners.set(type, (listeners.get(type) ?? new Set()).add(listener)),
  removeEventListener: (type: string, listener: () => void) =>
    listeners.get(type)?.delete(listener),
};

function fire(type: string) {
  for (const listener of [...(listeners.get(type) ?? [])]) listener();
}

function takeDispatched(): string[] {
  return lab.dispatched.splice(0);
}

beforeEach(async () => {
  vi.useFakeTimers();
  vi.spyOn(Math, "random").mockReturnValue(0);
  vi.stubGlobal("window", target);
  vi.stubGlobal("document", target);
  attempts = [];
  lab.effects = [];
  lab.dispatched = [];
  lab.visible = true;
  // React lifecycle is mocked for this test harness.
  // eslint-disable-next-line react-hooks/rules-of-hooks
  useNotificationStream();
  cleanups = lab.effects.flatMap((effect) => {
    const cleanup = effect();
    return cleanup ? [cleanup] : [];
  });
  await vi.advanceTimersByTimeAsync(0);
});

afterEach(() => {
  cleanups.forEach((cleanup) => cleanup());
  listeners.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("useNotificationStream", () => {
  it("reconciles open readers and the timer when the stream opens, and nothing on other events", async () => {
    const hints: unknown[] = [];
    cleanups.push(onContentChanged((change) => hints.push(change)));

    await attempts[0].play(heartbeat);
    expect(takeDispatched()).toEqual([]);

    await attempts[0].play(ready);
    expect(takeDispatched()).toEqual(["timer"]);
    expect(hints).toEqual([null]);
  });

  it("recovers everything on a READY in the middle of a stream", async () => {
    await attempts[0].play(ready);
    takeDispatched();

    await attempts[0].play(ready);

    expect(attempts).toHaveLength(1);
    expect(takeDispatched()).toEqual(["timer", "notifications", "content"]);
  });

  it("recovers on the READY of the next stream, not when it merely connects", async () => {
    await attempts[0].play(ready, new Error("unavailable"));
    takeDispatched();
    await vi.advanceTimersByTimeAsync(1000);
    expect(attempts).toHaveLength(2);
    expect(takeDispatched()).toEqual([]);

    await attempts[1].play(ready);

    expect(takeDispatched()).toEqual(["timer", "notifications", "content"]);
  });

  it("recovers when the first stream failed before it was ready", async () => {
    await attempts[0].play(new Error("unavailable"));
    await vi.advanceTimersByTimeAsync(1000);
    await attempts[1].play(ready);

    expect(takeDispatched()).toEqual(["timer", "notifications", "content"]);
  });

  it("leaves the content of a hidden tab until the person comes back to it", async () => {
    await attempts[0].play(ready);
    lab.visible = false;
    takeDispatched();
    await attempts[0].play(ready);
    expect(takeDispatched()).toEqual(["timer", "notifications"]);

    lab.visible = true;
    fire("visibilitychange");
    expect(takeDispatched()).toEqual(["content"]);
    await vi.advanceTimersByTimeAsync(5000);
    fire("focus");
    expect(takeDispatched()).toEqual([]);
  });

  it("recovers once and not at once when the organization changes what types allow by default", async () => {
    await attempts[0].play(ready);
    takeDispatched();
    vi.spyOn(Math, "random").mockReturnValue(0.5);
    const changes: unknown[] = [];
    cleanups.push(onContentAccessChanged((change) => changes.push(change)));
    const change = { contentId: "", action: "access_mode_changed" };
    const notes = { ...change, contentType: ContentType.NOTE };
    const events = { ...change, contentType: ContentType.CALENDAR_EVENT };

    await attempts[0].play(
      { eventType: EventType.CONTENT_ACCESS_CHANGED, contentAccessChanged: notes },
      { eventType: EventType.CONTENT_ACCESS_CHANGED, contentAccessChanged: events },
      { eventType: EventType.CONTENT_ACCESS_CHANGED, contentAccessChanged: notes },
    );
    await vi.advanceTimersByTimeAsync(2400);
    expect([...changes, ...takeDispatched()]).toEqual([]);

    await vi.advanceTimersByTimeAsync(5000);
    expect(changes).toEqual([notes, events]);
    expect(takeDispatched()).toEqual(["content"]);
  });

  it.each<[string, Step]>([
    ["fails", new Error("unavailable")],
    ["ends without an error", "end"],
  ])("waits longer each time a stream %s before it delivers anything", async (_, step) => {
    for (const [index, delay] of [1000, 2000, 4000].entries()) {
      expect(attempts).toHaveLength(index + 1);
      await attempts[index].play(step);
      await vi.advanceTimersByTimeAsync(delay - 1);
      expect(attempts).toHaveLength(index + 1);
      await vi.advanceTimersByTimeAsync(1);
    }

    // An event proves that the stream works, so the next drop starts over.
    await attempts[3].play(ready, step);
    await vi.advanceTimersByTimeAsync(1000);
    expect(attempts).toHaveLength(5);
  });

  it("reconnects at once when the browser is back online", async () => {
    for (const [index, delay] of [1000, 2000, 4000].entries()) {
      await attempts[index].play(new Error("offline"));
      await vi.advanceTimersByTimeAsync(delay);
    }
    await attempts[3].play(new Error("offline"));
    expect(attempts).toHaveLength(4);

    fire("online");
    await vi.advanceTimersByTimeAsync(0);

    expect(attempts).toHaveLength(5);
  });

  it("replaces a stream that went silent and recovers what it missed", async () => {
    await attempts[0].play(ready);
    for (let sent = 0; sent < 4; sent++) {
      await vi.advanceTimersByTimeAsync(30_000);
      await attempts[0].play(heartbeat);
    }
    expect(attempts).toHaveLength(1);
    takeDispatched();

    await vi.advanceTimersByTimeAsync(100_000);
    expect(attempts[0].signal.aborted).toBe(true);
    expect(attempts).toHaveLength(2);

    await attempts[1].play(ready);
    expect(takeDispatched()).toEqual(["timer", "notifications", "content"]);
  });

  it("replaces a stream on return only when it missed a heartbeat", async () => {
    await attempts[0].play(ready);
    await vi.advanceTimersByTimeAsync(30_000);
    fire("focus");
    expect(attempts[0].signal.aborted).toBe(false);

    await vi.advanceTimersByTimeAsync(6_000);
    fire("focus");
    await vi.advanceTimersByTimeAsync(1_000);

    expect(attempts[0].signal.aborted).toBe(true);
    expect(attempts).toHaveLength(2);
  });

  it("does not trust an open stream after the network was gone", async () => {
    await attempts[0].play(ready);

    fire("online");
    await vi.advanceTimersByTimeAsync(1_000);

    expect(attempts[0].signal.aborted).toBe(true);
    expect(attempts).toHaveLength(2);
  });

  it("opens no stream after it is gone", async () => {
    await attempts[0].play(new Error("unavailable"));
    cleanups.splice(0).forEach((cleanup) => cleanup());
    await vi.advanceTimersByTimeAsync(60_000);

    expect(attempts).toHaveLength(1);
    expect([...listeners.values()].every((held) => held.size === 0)).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });
});
