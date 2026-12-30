import { notificationsApi } from "@/features/notifications/api/notificationsApi";

/** Who last had push on in this browser, which itself keeps one subscription for everybody. */
const OWNER_KEY = "uniffy:push-owner";

export function isPushSupported(): boolean {
  return "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
}

function toBase64Url(key: ArrayBuffer): string {
  return btoa(String.fromCharCode(...new Uint8Array(key)))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

/** The server sends to a subscription only while the session that registered it lives. */
export async function registerPushSubscription(
  subscription: PushSubscription,
  userId: string,
): Promise<void> {
  const p256dh = subscription.getKey("p256dh");
  const auth = subscription.getKey("auth");
  if (!p256dh || !auth) throw new Error("Failed to extract push subscription keys.");
  await notificationsApi.registerPushSubscription({
    endpoint: subscription.endpoint,
    p256dhKey: toBase64Url(p256dh),
    authKey: toBase64Url(auth),
    userAgent: navigator.userAgent,
  });
  localStorage.setItem(OWNER_KEY, userId);
}

/** Decode VAPID base64url public key into the Uint8Array `applicationServerKey` expects. */
function urlBase64ToUint8Array(base64String: string): Uint8Array<ArrayBuffer> {
  const padding = "=".repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, "+").replace(/_/g, "/");
  return Uint8Array.from(window.atob(base64), (char) => char.charCodeAt(0));
}

/** Subscribes this browser and registers it; the caller already holds the browser's permission. */
export async function createPushSubscription(userId: string): Promise<void> {
  const { publicKey } = await notificationsApi.getVapidPublicKey({});
  if (!publicKey) throw new MissingPushConfigurationError();
  // Dedicated notification-only worker (no auth/fetch); registered on demand when the user opts in.
  const registration = await navigator.serviceWorker.register("/notification-worker.js");
  await navigator.serviceWorker.ready;
  const subscription = await registration.pushManager.subscribe({
    userVisibleOnly: true,
    applicationServerKey: urlBase64ToUint8Array(publicKey),
  });
  await registerPushSubscription(subscription, userId);
}

export class MissingPushConfigurationError extends Error {
  constructor() {
    super("Could not retrieve push configuration from server.");
    this.name = "MissingPushConfigurationError";
  }
}

/** True when the user had push on here, so a sign-in turns it on again without asking. */
export function hadPushOn(userId: string): boolean {
  return localStorage.getItem(OWNER_KEY) === userId;
}

/**
 * Brings push in line with who signed in: this browser's subscription moves under the current
 * session, one another user made ends, and one the user's own sign-out ended comes back.
 */
export async function renewPushRegistration(userId: string, wanted: boolean): Promise<void> {
  if (!isPushSupported()) return;
  const registration = await navigator.serviceWorker.getRegistration("/");
  const subscription = await registration?.pushManager.getSubscription();
  if (subscription) {
    // Without an owner an earlier version made it, for whoever was signed in.
    const owner = localStorage.getItem(OWNER_KEY) ?? userId;
    if (owner === userId) await registerPushSubscription(subscription, userId);
    else await forgetPushSubscription();
    return;
  }
  if (!wanted || !hadPushOn(userId) || Notification.permission !== "granted") return;
  try {
    await createPushSubscription(userId);
  } catch (error) {
    // The banner offers it again on the next visit.
    localStorage.removeItem(OWNER_KEY);
    throw error;
  }
}

/** Ends push in this browser and takes the notifications it still shows off the screen. */
export async function forgetPushSubscription(): Promise<void> {
  if (!isPushSupported()) return;
  const registration = await navigator.serviceWorker.getRegistration("/");
  if (!registration) return;
  for (const notification of await registration.getNotifications()) notification.close();
  await (await registration.pushManager.getSubscription())?.unsubscribe();
}
