import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { NotificationType } from "@uniffy/proto/notifications/v1/notifications_pb";
import { notificationHref } from "@/features/notifications/utils/notificationTarget";

const SOURCE = readFileSync(
  new URL("../../../public/notification-worker.js", import.meta.url),
  "utf8",
);
const EVENT_URN = "urn:uniffy:content:CALENDAR_EVENT:0b6a3b52-7a43-4d55-8f0d-3f6a7c1b9d10";

/** The URL a click on the pushed notification opens. */
function clickUrl(notificationType: number, sourceUrn: string, metadata: Record<string, string>) {
  const listeners = new Map<string, (event: object) => void>();
  let shown: { data: { url: string } } | undefined;
  const worker = {
    addEventListener: (type: string, listener: (event: object) => void) =>
      listeners.set(type, listener),
    registration: {
      showNotification: (_title: string, options: { data: { url: string } }) => {
        shown = options;
      },
    },
  };
  new Function("self", SOURCE)(worker);
  const payload = { source_urn: sourceUrn, notification_type: notificationType, metadata };
  listeners.get("push")!({ data: { json: () => payload }, waitUntil: () => undefined });
  return new URL(shown!.data.url, "https://uniffy.test");
}

it.each([
  [NotificationType.CHAT_DM, { channel_id: "channel-1", message_id: "message-1" }],
  [NotificationType.CALENDAR_REMINDER, { channel_id: "channel-1" }],
  [NotificationType.TIMESHEET_SUBMITTED, { period_start: "2026-10-12", audience: "reviewer" }],
  [NotificationType.CALENDAR_CONNECTION_NEEDS_RECONNECT, { connection_id: "connection-1" }],
])("a click of type %s finds its page and names nothing in the URL", (type, target) => {
  const metadata = {
    ...target,
    channel_name: "Secret channel",
    team_name: "Secret team",
  } as unknown as Record<string, string>;
  const url = clickUrl(type, EVENT_URN, metadata);

  expect(decodeURIComponent(url.href)).not.toContain("Secret");
  const read = {
    notificationType: Number(url.searchParams.get("type")),
    sourceUrn: url.searchParams.get("urn")!,
    metadata: JSON.parse(url.searchParams.get("meta")!),
  };
  expect(notificationHref(read)).toBe(
    notificationHref({ notificationType: type, sourceUrn: EVENT_URN, metadata }),
  );
});

it("leaves the metadata out when none of it picks the page", () => {
  const url = clickUrl(NotificationType.CALENDAR_REMINDER, EVENT_URN, { team_name: "Secret team" });
  expect(url.searchParams.has("meta")).toBe(false);
});
