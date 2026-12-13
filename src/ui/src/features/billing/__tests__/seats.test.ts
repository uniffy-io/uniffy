import { describe, expect, it } from "vitest";
import { MEMBER_LIMIT_REACHED_REASON, friendlyErrorMessage } from "@/config/errorMessages";
import type { BillingPlanOfferInfo } from "@/features/billing/types/billing";
import { BILLING_ERROR_REASONS } from "@/features/billing/utils/billingErrors";
import {
  clampSeats,
  fewestSeats,
  seatBounds,
  seatEntry,
  seatRangeNote,
  seatRefusal,
  type MemberCounts,
} from "@/features/billing/utils/seats";

const team: BillingPlanOfferInfo = {
  plan: "team",
  name: "Team",
  selfServe: true,
  minSeats: 5,
  maxSeats: 50,
  memberCap: null,
  storageBytes: 250 * 1024 ** 3,
  storagePerSeat: true,
  unitAmount: 700,
  currency: "eur",
  available: true,
  customPrice: false,
};

function members(activeMembers: number, pendingInvitations = 0, maxMembers: number | null = null) {
  return { activeMembers, pendingInvitations, maxMembers } satisfies MemberCounts;
}

describe("fewestSeats", () => {
  it("counts open invitations on an uncapped organization", () => {
    expect(fewestSeats(members(3, 2))).toBe(5);
  });

  it("counts open invitations up to the current cap", () => {
    expect(fewestSeats(members(1, 1, 2))).toBe(2);
    expect(fewestSeats(members(1, 6, 2))).toBe(2);
  });

  it("never goes below the active members", () => {
    expect(fewestSeats(members(4, 0, 2))).toBe(4);
  });
});

describe("seatBounds", () => {
  it("starts at the active members when they exceed the plan minimum", () => {
    expect(seatBounds(team, members(7))).toEqual({ min: 7, max: 50, selectable: true });
  });

  it("starts above the open invitations so none of them fails to join", () => {
    expect(seatBounds(team, members(3, 4, 10))).toEqual({ min: 7, max: 50, selectable: true });
  });

  it("starts at the plan minimum for a small team", () => {
    expect(seatBounds(team, members(1))).toEqual({ min: 5, max: 50, selectable: true });
  });

  it("is not selectable when the members outgrow the plan", () => {
    expect(seatBounds(team, members(60))).toEqual({ min: 60, max: 50, selectable: false });
  });

  it("is not selectable for a plan without seats", () => {
    expect(seatBounds({ ...team, minSeats: 0, maxSeats: 0 }, members(2)).selectable).toBe(false);
  });

  it("is the plan's own range without member counts", () => {
    expect(seatBounds({ ...team, minSeats: 0 })).toEqual({ min: 1, max: 50, selectable: true });
  });
});

describe("clampSeats", () => {
  const bounds = seatBounds(team, members(6));

  it("keeps a value inside the range", () => {
    expect(clampSeats(12, bounds)).toBe(12);
  });

  it("raises a value below the active members", () => {
    expect(clampSeats(2, bounds)).toBe(6);
  });

  it("lowers a value above the plan maximum", () => {
    expect(clampSeats(80, bounds)).toBe(50);
  });

  it("rounds and recovers from a value that is not a number", () => {
    expect(clampSeats(6.6, bounds)).toBe(7);
    expect(clampSeats(Number.NaN, bounds)).toBe(6);
  });

  it("takes a bare range, as the seat stepper holds", () => {
    expect(clampSeats(0, { min: 1, max: 5 })).toBe(1);
    expect(clampSeats(9, { min: 1, max: 5 })).toBe(5);
  });
});

describe("seatEntry", () => {
  const range = { min: 5, max: 50 };

  it("accepts a typed count inside the range", () => {
    expect(seatEntry("5", range)).toBe(5);
    expect(seatEntry(" 50 ", range)).toBe(50);
  });

  it("refuses a count above the range instead of keeping the last good one", () => {
    expect(seatEntry("600", range)).toBeNull();
    expect(seatEntry("51", range)).toBeNull();
  });

  it("refuses a count below the range, empty text and anything not a whole number", () => {
    expect(seatEntry("3", range)).toBeNull();
    expect(seatEntry("0", range)).toBeNull();
    expect(seatEntry("", range)).toBeNull();
    expect(seatEntry("7.5", range)).toBeNull();
    expect(seatEntry("-6", range)).toBeNull();
  });

  it("names the range it refused", () => {
    expect(seatRangeNote("Team", 5, 50)).toBe("Team allows 5 to 50 seats.");
  });
});

describe("seatRefusal", () => {
  it("accepts a count inside the range and at or above the members", () => {
    expect(seatRefusal(5, team, members(5))).toBeNull();
  });

  it("refuses fewer seats than active members", () => {
    expect(seatRefusal(3, team, members(5))).toBe(
      "Seats cannot be fewer than your 5 active members.",
    );
    expect(seatRefusal(0, team, members(1))).toBe("Enter a whole number of seats.");
  });

  it("refuses a decrease that would strand open invitations", () => {
    expect(seatRefusal(7, team, members(6, 2, 8))).toBe(
      "Seats cannot be fewer than your 6 active members and 2 pending invitations. Revoke invitations on the Members page to go lower.",
    );
    expect(seatRefusal(8, team, members(6, 2, 8))).toBeNull();
  });

  it("lets seats rise even while older invitations exceed them", () => {
    expect(seatRefusal(8, team, members(6, 6, 7))).toBeNull();
  });

  it("refuses a count below the plan minimum once the members fit", () => {
    expect(seatRefusal(3, team, members(1))).toBe("Team allows 5 to 50 seats.");
  });

  it("refuses a count above the plan maximum", () => {
    expect(seatRefusal(51, team, members(5))).toBe("Team allows 5 to 50 seats.");
  });

  it("explains when the members outgrow the plan", () => {
    expect(seatRefusal(60, team, members(60))).toBe(
      "Team allows up to 50 seats. You have 60 active members.",
    );
  });

  it("names the invitations when they push the organization past the plan", () => {
    expect(seatRefusal(52, team, members(48, 4))).toBe(
      "Team allows up to 50 seats. You have 48 active members and 4 pending invitations.",
    );
  });

  it("refuses a fractional count", () => {
    expect(seatRefusal(2.5, team, members(1))).toBe("Enter a whole number of seats.");
  });
});

describe("billing refusal copy", () => {
  it("words every typed reason the thunks reject with", () => {
    for (const reason of BILLING_ERROR_REASONS) {
      expect(friendlyErrorMessage(reason), reason).not.toBe(reason);
    }
  });
});

describe("billing refusal reasons", () => {
  it("name billing, apart from the member cap every deployment shares", () => {
    for (const reason of BILLING_ERROR_REASONS) {
      if (reason === MEMBER_LIMIT_REACHED_REASON) continue;
      expect(reason.startsWith("billing_"), reason).toBe(true);
    }
  });
});
