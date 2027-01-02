import { describe, expect, it } from "vitest";
import type { SerializedTimesheet } from "@features/projects/timeSerializer";
import {
  canRecall,
  canSubmit,
  graceLeft,
  hasNews,
  sheetFor,
  sheetSummary,
  statusLook,
} from "@features/projects/timesheetStatus";

const NOW = Date.parse("2026-10-27T12:00:00Z");

function sheet(overrides: Partial<SerializedTimesheet> = {}): SerializedTimesheet {
  return {
    id: "sheet-1",
    userId: "bob",
    periodStart: "2026-10-19",
    periodEnd: "2026-10-25",
    status: "open",
    submittedAt: null,
    submitComment: "",
    reviewComment: "",
    graceUntil: null,
    locked: false,
    periodClosed: false,
    canReview: false,
    totalMinutes: 2400,
    requiredMinutes: 2400,
    submittedToUserId: null,
    reviewerUserIds: [],
    ...overrides,
  };
}

describe("hasNews", () => {
  it("is quiet about a period that runs", () => {
    expect(hasNews(sheet(), NOW)).toBe(false);
  });

  it.each([
    { status: "submitted" as const },
    { status: "rejected" as const },
    { locked: true },
    { periodClosed: true },
    { graceUntil: "2026-10-28T12:00:00Z" },
  ])("speaks up for %o", (change) => {
    expect(hasNews(sheet(change), NOW)).toBe(true);
  });
});

describe("sheet actions", () => {
  it("submits an open or rejected sheet and recalls a submitted one", () => {
    expect(canSubmit(sheet(), NOW)).toBe(true);
    expect(canSubmit(sheet({ status: "rejected" }), NOW)).toBe(true);
    expect(canSubmit(sheet({ status: "approved" }), NOW)).toBe(false);
    expect(canRecall(sheet({ status: "submitted" }))).toBe(true);
    expect(canRecall(sheet({ status: "submitted", periodClosed: true }))).toBe(false);
  });

  it("submits a locked sheet only while grace runs", () => {
    expect(canSubmit(sheet({ locked: true }), NOW)).toBe(false);
    expect(canSubmit(sheet({ locked: true, graceUntil: "2026-10-28T12:00:00Z" }), NOW)).toBe(true);
  });
});

describe("sheetSummary", () => {
  it("names the reviewer a submitted sheet waits on", () => {
    const summary = sheetSummary(
      sheet({ status: "submitted", submittedAt: "2026-10-26T09:00:00Z" }),
      "Alice Johnson",
      NOW,
    );
    expect(summary.label).toBe("Submitted");
    expect(summary.detail).toBe("Waiting for review by Alice Johnson since Oct 26.");
  });

  it("says how to change the hours of a submitted sheet", () => {
    const { detail } = sheetSummary(sheet({ status: "submitted", locked: true }), undefined, NOW);
    expect(detail).toBe("Waiting for review. Recall it to change the hours.");
  });

  it("adds the grace window to an approved sheet", () => {
    const summary = sheetSummary(
      sheet({ status: "approved", graceUntil: "2026-10-28T12:00:00Z" }),
      undefined,
      NOW,
    );
    expect(summary.tone).toBe("success");
    expect(summary.detail).toBe("Your reviewer approved this period. Open for edits for 24h more.");
  });

  it("reads an open sheet past its lock date as locked", () => {
    const summary = sheetSummary(sheet({ locked: true }), undefined, NOW);
    expect(summary.label).toBe("Locked");
    expect(summary.tone).toBe("default");
  });
});

describe("sheetFor", () => {
  it("finds the sheet whose period holds the day", () => {
    const first = sheet();
    const second = sheet({ periodStart: "2026-10-26", periodEnd: "2026-11-01" });
    expect(sheetFor([first, second], "2026-10-27")).toBe(second);
    expect(sheetFor([first, undefined], "2026-11-05")).toBeUndefined();
  });
});

describe("rejected detail", () => {
  it("ends the reviewer's reason before the grace sentence", () => {
    const summary = sheetSummary(
      sheet({
        status: "rejected",
        reviewComment: "Please add notes",
        graceUntil: "2026-10-28T12:00:00Z",
      }),
      undefined,
      NOW,
    );
    expect(summary.detail).toBe("Rejected: Please add notes. Open for edits for 24h more.");
  });
});

describe("statusLook", () => {
  it("reads a closed period and an open sheet past its lock as such", () => {
    expect(statusLook("approved", true, true)).toEqual({ label: "Closed", tone: "default" });
    expect(statusLook("open", true, false)).toEqual({ label: "Locked", tone: "default" });
    expect(statusLook("submitted", true, false)).toEqual({ label: "Submitted", tone: "info" });
  });
});

describe("graceLeft", () => {
  it("counts hours while grace runs and says nothing after", () => {
    expect(graceLeft(sheet({ graceUntil: "2026-10-27T17:00:00Z" }), NOW)).toBe("for 5h more");
    expect(graceLeft(sheet({ graceUntil: "2026-10-27T11:00:00Z" }), NOW)).toBeNull();
  });
});
