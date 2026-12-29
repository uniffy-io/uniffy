import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  forgetPushSubscription,
  hadPushOn,
  registerPushSubscription,
  renewPushRegistration,
} from "@/features/notifications/utils/pushRegistration";

const register = vi.hoisted(() => vi.fn());
const subscribe = vi.hoisted(() => vi.fn());
vi.mock("@/features/notifications/api/notificationsApi", () => ({
  notificationsApi: {
    registerPushSubscription: register,
    getVapidPublicKey: async () => ({ publicKey: "AQID" }),
  },
}));

const shown = { close: vi.fn() };
const subscription = {
  endpoint: "https://push.test/1",
  getKey: () => new Uint8Array([1, 2, 3]).buffer,
  unsubscribe: vi.fn(async () => true),
} as unknown as PushSubscription;
let current: PushSubscription | null;

beforeEach(() => {
  vi.clearAllMocks();
  current = subscription;
  const stored = new Map<string, string>();
  subscribe.mockResolvedValue(subscription);
  vi.stubGlobal("window", { PushManager: class {}, Notification: class {}, atob });
  vi.stubGlobal("Notification", { permission: "granted" });
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => void stored.set(key, value),
    removeItem: (key: string) => void stored.delete(key),
  });
  vi.stubGlobal("navigator", {
    userAgent: "test",
    serviceWorker: {
      getRegistration: async () => ({
        getNotifications: async () => [shown],
        pushManager: { getSubscription: async () => current },
      }),
      register: async () => ({ pushManager: { subscribe } }),
      ready: Promise.resolve(),
    },
  });
});
afterEach(() => vi.unstubAllGlobals());

it("registers the subscription again for the session of the user who made it", async () => {
  await registerPushSubscription(subscription, "alice");
  await renewPushRegistration("alice", true);
  expect(register).toHaveBeenCalledTimes(2);
  expect(subscription.unsubscribe).not.toHaveBeenCalled();
});

it("keeps a subscription an earlier version made without naming its owner", async () => {
  await renewPushRegistration("alice", true);
  expect(register).toHaveBeenCalledOnce();
  expect(subscription.unsubscribe).not.toHaveBeenCalled();
});

it("turns push on again after the same user signed out and in, and for nobody else", async () => {
  await registerPushSubscription(subscription, "alice");
  await forgetPushSubscription();
  current = null;
  await renewPushRegistration("bob", true);
  await renewPushRegistration("alice", false);
  expect(subscribe).not.toHaveBeenCalled();
  await renewPushRegistration("alice", true);
  expect(subscribe).toHaveBeenCalledOnce();
  expect(register).toHaveBeenCalledTimes(2);
});

it("leaves the offer to the banner when the browser refuses", async () => {
  await registerPushSubscription(subscription, "alice");
  current = null;
  subscribe.mockRejectedValue(new Error("push service unavailable"));
  await expect(renewPushRegistration("alice", true)).rejects.toThrow("push service unavailable");
  expect(hadPushOn("alice")).toBe(false);
});

it("ends a subscription another user left behind instead of taking it over", async () => {
  await registerPushSubscription(subscription, "alice");
  await renewPushRegistration("bob", true);
  expect(register).toHaveBeenCalledOnce();
  expect(subscription.unsubscribe).toHaveBeenCalledOnce();
});

it("does nothing where push was never turned on", async () => {
  current = null;
  await renewPushRegistration("alice", true);
  expect(register).not.toHaveBeenCalled();
});

it("takes shown notifications off the screen on sign-out", async () => {
  await forgetPushSubscription();
  expect(shown.close).toHaveBeenCalledOnce();
  expect(subscription.unsubscribe).toHaveBeenCalledOnce();
});
