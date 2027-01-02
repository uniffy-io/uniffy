import { create } from "@bufbuild/protobuf";
import { describe, expect, it } from "vitest";
import { CallRecordSchema, CallInvitationOutcome } from "@uniffy/proto/calls/v1/calls_pb";
import { SearchResultType } from "@uniffy/proto/search/v1/search_pb";
import { historyRecordToPlain, callDuration } from "@features/calls/historySerializer";
import { nativeRouteFor } from "@shared/lib/contentTypes";
import { appPathForLink } from "@shared/lib/appLinks";

describe("call history", () => {
  it("keeps a missed invitation alongside later attendance", () => {
    const record = historyRecordToPlain(
      create(CallRecordSchema, {
        call: {
          id: "call",
          channelId: "channel",
          startedAt: { seconds: 60n },
          endedAt: { seconds: 190n },
        },
        attended: true,
        invitationOutcome: CallInvitationOutcome.MISSED,
      }),
    );
    expect(record.attended).toBe(true);
    expect(record.outcome).toBe("Missed");
    expect(callDuration(record)).toBe("2 min");
  });
  it("opens search, web and native links at the same record", () => {
    const id = "0e8f1b9e-6f0a-4a53-9c1f-0d5f3b1f2a77";
    const server = "https://example.com";
    expect(nativeRouteFor(SearchResultType.CALL, id)).toBe(`/calls/${id}`);
    expect(appPathForLink(`${server}/calls/${id}`, server)).toBe(`/calls/${id}`);
    expect(appPathForLink(`uniffy://calls/${id}`, server)).toBe(`/calls/${id}`);
    expect(appPathForLink(`https://other.com/calls/${id}`, server)).toBeNull();
  });
});
