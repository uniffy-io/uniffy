import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { create, type MessageInitShape } from "@bufbuild/protobuf";
import { timestampFromDate } from "@bufbuild/protobuf/wkt";
import {
  PlatformUserSummarySchema,
  type PlatformUserDeletionSchema,
} from "@uniffy/proto/superadmin/v1/system_directory_pb";
import {
  deletionBadge,
  deletionReport,
  deletionStage,
} from "@/features/platform/utils/deletionState";
import { setPreferredTimeZone } from "@/shared/utils/timezone";

const NOW = new Date("2026-12-14T12:00:00Z");
const AHEAD = new Date("2026-12-17T12:00:00Z");
const PASSED = new Date("2026-12-12T12:00:00Z");
const BILLING_WAIT = "organization:0d9f:purge: PurgeNotReadyError";

function scheduled(
  deletion: MessageInitShape<typeof PlatformUserDeletionSchema> = {},
  scheduledFor = AHEAD,
) {
  return create(PlatformUserSummarySchema, {
    id: "user-1",
    deletionScheduledFor: timestampFromDate(scheduledFor),
    deletion,
  });
}

function text(user: ReturnType<typeof scheduled>): string {
  const report = deletionReport(user);
  return [report.title, ...report.lines].join("\n");
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  setPreferredTimeZone("Europe/Sofia");
});

afterEach(() => {
  vi.useRealTimers();
  setPreferredTimeZone(null);
});

describe("deletionStage", () => {
  it("tells waiting for billing from a failure by the kind of error", () => {
    expect(deletionStage(scheduled())).toBe("scheduled");
    expect(deletionStage(scheduled({ heldAt: timestampFromDate(NOW) }))).toBe("held");
    expect(deletionStage(scheduled({ erasing: true }))).toBe("erasing");
    expect(deletionStage(scheduled({ erasing: true, lastFailure: "audit: RuntimeError" }))).toBe(
      "erasing",
    );
    expect(deletionStage(scheduled({ erasing: true, lastFailure: BILLING_WAIT }))).toBe(
      "waiting-for-billing",
    );
  });
});

describe("deletionBadge", () => {
  it("counts down to the erasure and says soon once the date has passed", () => {
    expect(deletionBadge(scheduled()).label).toBe("Deletion in 3d");
    expect(deletionBadge(scheduled({}, NOW)).label).toBe("Deletion soon");
  });

  it("names a hold, an erasure under way, a wait for billing and an overdue one", () => {
    expect(deletionBadge(scheduled({ heldAt: timestampFromDate(NOW) }, PASSED))).toEqual({
      label: "Deletion on hold",
      tone: "warning",
    });
    expect(deletionBadge(scheduled({ erasing: true }, PASSED)).label).toBe("Erasing");
    expect(deletionBadge(scheduled({ erasing: true, overdue: true }, PASSED)).label).toBe(
      "Erasure overdue",
    );
    expect(deletionBadge(scheduled({ overdue: true }, PASSED)).label).toBe("Erasure overdue");
    expect(
      deletionBadge(scheduled({ erasing: true, overdue: true, lastFailure: BILLING_WAIT }, PASSED)),
    ).toEqual({ label: "Waits for billing", tone: "warning" });
  });
});

describe("deletionReport", () => {
  it("shows since when and why a deletion is on hold", () => {
    const held = scheduled({ heldAt: timestampFromDate(NOW), holdReason: "Court order 12" });

    expect(text(held)).toBe(
      [
        "On hold since Dec 14, 2026, 2:00 PM GMT+2",
        "Reason: Court order 12",
        "The erasure is due on Dec 17, 2026, 2:00 PM GMT+2.",
        "Nothing is erased until an operator releases the hold.",
      ].join("\n"),
    );
  });

  it("shows the attempts and the last failure of a stuck erasure", () => {
    const stuck = scheduled(
      {
        erasing: true,
        overdue: true,
        attempts: 26,
        startedAt: timestampFromDate(PASSED),
        lastFailure: "audit: RuntimeError",
      },
      PASSED,
    );

    expect(deletionReport(stuck).title).toBe("Erasure overdue");
    expect(text(stuck)).toContain("Started Dec 12, 2026, 2:00 PM GMT+2, 26 attempts so far.");
    expect(text(stuck)).toContain("Last failure: audit: RuntimeError.");
    expect(text(stuck)).toContain("can no longer be cancelled or put on hold");
  });

  it("does not call a wait for billing a failure", () => {
    const waiting = scheduled({ erasing: true, attempts: 1, lastFailure: BILLING_WAIT }, PASSED);

    expect(text(waiting)).toContain("a subscription that has not ended");
    expect(text(waiting)).not.toContain("Last failure");
    expect(text(waiting)).toContain("1 attempt so far.");
  });

  it("points at the worker when an overdue erasure never started", () => {
    expect(text(scheduled({ overdue: true }, PASSED))).toContain(
      "Check that the core worker runs.",
    );
    expect(text(scheduled())).toContain("an operator can cancel it or put it on hold");
  });
});
