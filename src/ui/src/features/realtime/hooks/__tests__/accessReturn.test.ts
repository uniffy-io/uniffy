import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import * as encoding from "lib0/encoding";
import { ContentType } from "@uniffy/proto/common/v1/common_pb";
import { emitContentAccessChanged } from "@/features/notifications/contentAccessEmitter";
import { docNameFor } from "@/features/realtime/docNames";
import { useDocSession, type UseDocSessionOptions } from "@/features/realtime/hooks/useDocSession";
import { encodeGeneration } from "@/features/realtime/protocol";
import {
  FakeWebSocket,
  GENERATION,
  installRealtimeGlobals,
  ORGANIZATION,
} from "@/features/realtime/hooks/__tests__/realtimeHarness";

interface Slot {
  value?: unknown;
  deps?: readonly unknown[];
  cleanup?: void | (() => void);
}

/** The part of React one hook needs: it renders again until no state changed. */
const react = vi.hoisted(() => {
  const host = { slots: [] as Slot[], cursor: 0, stale: false, effects: [] as (() => void)[] };
  const next = () => (host.slots[host.cursor++] ??= {});
  const changed = (slot: Slot, deps: readonly unknown[]) =>
    !slot.deps || deps.some((value, index) => !Object.is(value, slot.deps![index]));
  return {
    host,
    hooks: {
      useRef: (value: unknown) => (next().value ??= { current: value }),
      useState: (initial: unknown) => {
        const slot = next();
        if (!("value" in slot)) slot.value = initial;
        const set = (update: unknown) => {
          const value = typeof update === "function" ? update(slot.value) : update;
          if (Object.is(value, slot.value)) return;
          slot.value = value;
          host.stale = true;
        };
        return [slot.value, set];
      },
      useMemo: (create: () => unknown, deps: readonly unknown[]) => {
        const slot = next();
        if (changed(slot, deps)) Object.assign(slot, { value: create(), deps });
        return slot.value;
      },
      useEffect: (effect: () => void | (() => void), deps: readonly unknown[]) => {
        const slot = next();
        if (!changed(slot, deps)) return;
        slot.deps = deps;
        host.effects.push(() => {
          slot.cleanup?.();
          slot.cleanup = effect();
        });
      },
    },
  };
});
vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  ...react.hooks,
}));
vi.mock("@/app/hooks", () => ({
  useAppSelector: (select: (state: unknown) => unknown) =>
    select({ auth: { currentOrganizationId: ORGANIZATION, user: { id: "user" } } }),
}));

const OPTIONS = { contentType: "TASK", contentId: "returning", enabled: true, canEdit: true };
const DOC_NAME = docNameFor("TASK", "returning");

function render(options: Partial<UseDocSessionOptions> = {}) {
  let session;
  do {
    react.host.cursor = 0;
    react.host.stale = false;
    // React lifecycle is mocked for this test harness.
    // eslint-disable-next-line react-hooks/rules-of-hooks
    session = useDocSession({ ...OPTIONS, ...options });
    for (const run of react.host.effects.splice(0)) run();
  } while (react.host.stale);
  return session!;
}

function denial(scope: 0 | 1, reason: string): Uint8Array {
  const encoder = encoding.createEncoder();
  encoding.writeVarUint(encoder, 2);
  encoding.writeVarUint(encoder, scope);
  encoding.writeVarString(encoder, reason);
  return encoding.toUint8Array(encoder);
}

function openSession() {
  render();
  const ws = FakeWebSocket.instances.at(-1)!;
  ws.readyState = FakeWebSocket.OPEN;
  ws.onopen?.();
  ws.receive(DOC_NAME, encodeGeneration(GENERATION));
  return { ws, session: render() };
}

beforeAll(installRealtimeGlobals);
beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  for (const slot of react.host.slots.splice(0)) slot.cleanup?.();
  vi.runOnlyPendingTimers();
  vi.useRealTimers();
});

it("starts a fresh session once the server serves a lost document again", () => {
  const { ws, session } = openSession();
  ws.receive(DOC_NAME, denial(1, "access revoked"));
  expect(render()).toMatchObject({ status: "access_lost", sessionId: session.sessionId });

  emitContentAccessChanged({
    contentType: ContentType.PROJECT,
    contentId: "project",
    action: "granted",
  });
  vi.advanceTimersByTime(1000);
  ws.receive(DOC_NAME, encodeGeneration(GENERATION));

  const fresh = render();
  expect(fresh.status).toBe("connected");
  expect(fresh.ydoc).not.toBe(session.ydoc);
});

it("starts a fresh session once the host allows a view-only session to edit again", () => {
  const { ws, session } = openSession();
  ws.receive(DOC_NAME, denial(0, "edit access removed"));
  expect(render()).toMatchObject({ status: "permission_lost", sessionId: session.sessionId });
  expect(render({ canEdit: false }).status).toBe("permission_lost");

  const fresh = render({ canEdit: true });
  expect(fresh.status).toBe("connected");
  expect(fresh.ydoc).not.toBe(session.ydoc);
});
