import { describe, expect, it, vi } from "vitest";
import { QueryClient } from "@tanstack/react-query";
import { CallReaction } from "@uniffy/proto/calls/v1/calls_pb";
import {
  activeCallsKey,
  applyParticipantEvent,
  pushCallReaction,
  pushRingInvite,
  reactionsKey,
  recordEndedCall,
  ringInvitesKey,
  upsertActiveCall,
  syncActiveCalls,
  setCallHost,
} from "@features/calls/useCallsState";
import type { PlainCall } from "@features/calls/callsSerializer";
vi.mock("@core/providers/AuthContext", () => ({ useAuth: vi.fn() }));
const call: PlainCall = {
  id: "call",
  channelId: "channel",
  callType: "CHANNEL",
  hostUserId: "host",
  initiatorUserId: "host",
  startedAtSeconds: 1,
  participants: [
    {
      userId: "user",
      deviceId: "device",
      identity: "user:device",
      displayName: "Member",
      avatarUrl: null,
      joinedAtSeconds: 2,
      micEnabled: false,
      cameraEnabled: false,
      screenSharing: false,
      handRaisedAt: null,
      handRevision: 2,
    },
  ],
};
describe("call participation cache", () => {
  it("keeps host lowering when an older media event arrives", () => {
    const qc = new QueryClient();
    upsertActiveCall(qc, "org", call);
    applyParticipantEvent(
      qc,
      "org",
      "channel",
      "call",
      {
        ...call.participants[0],
        handRevision: 1,
        handRaisedAt: "2026-10-29T10:00:00.000Z",
        micEnabled: true,
      },
      "state",
    );
    const data = qc.getQueryData<Record<string, PlainCall>>(activeCallsKey("org"));
    expect(data?.channel.participants[0]).toMatchObject({
      handRevision: 2,
      handRaisedAt: null,
      micEnabled: true,
    });
    applyParticipantEvent(qc, "org", "channel", "call", call.participants[0], "left");
    expect(
      qc.getQueryData<Record<string, PlainCall>>(activeCallsKey("org"))?.channel.participants,
    ).toEqual([]);
  });
  it("reconnect restores raised hands from snapshot", () => {
    const qc = new QueryClient();
    const raised = {
      ...call,
      participants: [
        { ...call.participants[0], handRevision: 3, handRaisedAt: "2026-10-29T10:00:00.000Z" },
      ],
    };
    syncActiveCalls(qc, "org", [raised]);
    syncActiveCalls(qc, "org", [call]);
    expect(
      qc.getQueryData<Record<string, PlainCall>>(activeCallsKey("org"))?.channel.participants[0]
        .handRaisedAt,
    ).toBe(raised.participants[0].handRaisedAt);
  });
  it("ignores expired reactions and bounds active reactions", () => {
    const qc = new QueryClient();
    const reaction = {
      id: "expired",
      callId: "call",
      userId: "user",
      displayName: "Member",
      reaction: CallReaction.AGREE,
      expiresAt: 1,
    };
    pushCallReaction(qc, "org", reaction);
    expect(qc.getQueryData(reactionsKey("org"))).toBeUndefined();
    for (let i = 0; i < 10; i++)
      pushCallReaction(qc, "org", { ...reaction, id: String(i), expiresAt: Date.now() + 5000 });
    expect(qc.getQueryData(reactionsKey("org"))).toHaveLength(5);
  });
});

describe("a call that is over", () => {
  const ring = (callId: string) => ({
    callId,
    channelId: "channel",
    channelName: "Team",
    callType: "DIRECT" as const,
    callerUserId: "host",
    callerName: "Host",
    callerAvatarUrl: null,
    expiresAtSeconds: Date.now() / 1000 + 30,
  });
  const ended = { callId: "call", channelId: "channel", reason: "ALL_LEFT" as const, atMs: 1 };
  const ringing = (qc: QueryClient) =>
    qc.getQueryData<{ callId: string }[]>(ringInvitesKey("org"))?.map(({ callId }) => callId) ?? [];

  it("stops ringing and leaves the channel, while another call goes on", () => {
    const qc = new QueryClient();
    upsertActiveCall(qc, "org", call);
    pushRingInvite(qc, "org", ring("call"));
    pushRingInvite(qc, "org", ring("other"));
    recordEndedCall(qc, "org", ended);
    expect(ringing(qc)).toEqual(["other"]);
    expect(qc.getQueryData(activeCallsKey("org"))).toEqual({});
  });

  it("does not ring when its end arrived first", () => {
    const qc = new QueryClient();
    recordEndedCall(qc, "org", ended);
    pushRingInvite(qc, "org", ring("call"));
    expect(ringing(qc)).toEqual([]);
  });
});

it("keeps audience roles when a stale call snapshot arrives", () => {
  const qc = new QueryClient();
  upsertActiveCall(qc, "org", {
    ...call,
    townHall: true,
    speakerUserIds: [],
    publishingRevision: 4,
  });
  syncActiveCalls(qc, "org", [
    { ...call, townHall: false, speakerUserIds: ["user"], publishingRevision: 3 },
  ]);
  setCallHost(qc, "org", "call", "departed", 3);
  expect(
    qc.getQueryData<Record<string, PlainCall>>(activeCallsKey("org"))?.channel.hostUserId,
  ).toBe("host");
  expect(qc.getQueryData<Record<string, PlainCall>>(activeCallsKey("org"))?.channel).toMatchObject({
    townHall: true,
    speakerUserIds: [],
    publishingRevision: 4,
  });
  upsertActiveCall(qc, "org", { ...call, townHall: false, publishingRevision: 5 });
  expect(qc.getQueryData<Record<string, PlainCall>>(activeCallsKey("org"))?.channel.townHall).toBe(
    false,
  );
});
