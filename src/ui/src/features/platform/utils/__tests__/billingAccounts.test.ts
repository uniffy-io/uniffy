import { afterEach, describe, expect, it, vi } from "vitest";
import { create, type MessageInitShape } from "@bufbuild/protobuf";
import { BillingPlan, BillingStatus } from "@uniffy/proto/billing/v1/billing_pb";
import {
  PlatformBillingAccountSchema,
  PlatformSpecialTermsSchema,
  type PlatformBillingAccount,
} from "@uniffy/proto/superadmin/v1/platform_billing_pb";
import type { BillingPlanOfferInfo } from "@/features/billing/types/billing";
import { entitledCaps, offerCapsTerms } from "@/features/billing/utils/caps";
import {
  appendAccounts,
  fetchLoadedAccounts,
  compDefaults,
  compOffers,
  dayInZone,
  endOfDayInstant,
  followUpReload,
  refreshAccounts,
  refreshAfter,
  replaceAccount,
  seatsError,
  untilError,
} from "@/features/platform/utils/billingAccounts";

const GIB = 1024 ** 3;

const offer = (
  fields: Partial<BillingPlanOfferInfo> & Pick<BillingPlanOfferInfo, "plan" | "name">,
) =>
  ({
    selfServe: false,
    minSeats: 0,
    maxSeats: 0,
    memberCap: null,
    storageBytes: 0,
    storagePerSeat: false,
    unitAmount: null,
    currency: "",
    available: false,
    customPrice: false,
    ...fields,
  }) satisfies BillingPlanOfferInfo;

const FREE = offer({ plan: "free", name: "Free", memberCap: 5, storageBytes: 10 * GIB });
const TEAM = offer({
  plan: "team",
  name: "Team",
  selfServe: true,
  minSeats: 5,
  maxSeats: 50,
  storageBytes: 250 * GIB,
  storagePerSeat: true,
});
const BUSINESS = offer({
  plan: "business",
  name: "Business",
  selfServe: true,
  minSeats: 5,
  maxSeats: 500,
  storageBytes: 1024 * GIB,
  storagePerSeat: true,
});
const CATALOG: BillingPlanOfferInfo[] = [FREE, TEAM, BUSINESS];

function account(
  fields: MessageInitShape<typeof PlatformBillingAccountSchema> = {},
): PlatformBillingAccount {
  return create(PlatformBillingAccountSchema, {
    organizationId: "org-1",
    organizationName: "Acme",
    organizationSlug: "acme",
    effectivePlan: BillingPlan.FREE,
    status: BillingStatus.NONE,
    activeMembers: 4,
    ...fields,
  });
}

describe("plan catalog", () => {
  it("offers only plans sold per seat as a complimentary plan", () => {
    expect(compOffers(CATALOG).map((candidate) => candidate.plan)).toEqual(["team", "business"]);
  });

  it("takes an organization's special seat range for every paid plan", () => {
    const special = create(PlatformSpecialTermsSchema, { minSeats: 2, maxSeats: 900, reason: "x" });
    expect(
      compOffers(CATALOG, special).map(({ plan, minSeats, maxSeats }) => ({
        plan,
        minSeats,
        maxSeats,
      })),
    ).toEqual([
      { plan: "team", minSeats: 2, maxSeats: 900 },
      { plan: "business", minSeats: 2, maxSeats: 900 },
    ]);
  });

  it("keeps the plan's range when the special terms only add extras", () => {
    const special = create(PlatformSpecialTermsSchema, { extraMembers: 5, reason: "x" });
    expect(compOffers(CATALOG, special)[0]).toBe(TEAM);
  });
});

describe("compDefaults", () => {
  const offers = compOffers(CATALOG);

  it("starts from the complimentary plan in force", () => {
    const comped = account({
      effectivePlan: BillingPlan.BUSINESS,
      compPlan: BillingPlan.BUSINESS,
      compSeats: 25,
      effectiveSeats: 25,
    });
    expect(compDefaults(comped, offers)).toEqual({ plan: "business", seats: 25 });
  });

  it("keeps the paid plan and seats of a subscriber", () => {
    const paying = account({
      effectivePlan: BillingPlan.TEAM,
      status: BillingStatus.ACTIVE,
      effectiveSeats: 8,
    });
    expect(compDefaults(paying, offers)).toEqual({ plan: "team", seats: 8 });
  });

  it("covers the active members of a free organization within the plan bounds", () => {
    expect(compDefaults(account({ activeMembers: 12 }), offers)).toEqual({
      plan: "team",
      seats: 12,
    });
    expect(compDefaults(account({ activeMembers: 80 }), offers)?.seats).toBe(50);
    expect(compDefaults(account({ activeMembers: 2 }), offers)?.seats).toBe(5);
  });

  it("has nothing to offer without a catalog", () => {
    expect(compDefaults(account(), [])).toBeNull();
  });
});

describe("seatsError", () => {
  it("accepts a whole number inside the plan bounds", () => {
    expect(seatsError("5", TEAM)).toBeNull();
    expect(seatsError(" 50 ", TEAM)).toBeNull();
  });

  it("names the bounds in the words the billing page uses", () => {
    expect(seatsError("51", TEAM)).toBe("Team allows 5 to 50 seats.");
    expect(seatsError("4", BUSINESS)).toBe("Business allows 5 to 500 seats.");
  });

  it("refuses empty, fractional and missing plan input", () => {
    expect(seatsError("", TEAM)).toBe("Enter a seat count.");
    expect(seatsError("2.5", TEAM)).toBe("Seats must be a whole number.");
    expect(seatsError("3", undefined)).toBe("Pick a plan.");
  });
});

describe("comp caps", () => {
  const compCaps = (
    grant: BillingPlanOfferInfo,
    seats: number,
    special?: Parameters<typeof entitledCaps>[2],
  ) => entitledCaps([offerCapsTerms(grant)], seats, special);

  it("pools storage per seat", () => {
    expect(compCaps(TEAM, 6)).toEqual({ members: 6, storageBytes: 1500 * GIB });
  });

  it("keeps a flat pool on a plan without per seat storage", () => {
    expect(compCaps({ ...TEAM, storagePerSeat: false }, 6).storageBytes).toBe(250 * GIB);
  });

  it("adds the special extras on top, as the server does", () => {
    const special = create(PlatformSpecialTermsSchema, {
      extraMembers: 20,
      extraStorageGib: 500,
      reason: "x",
    });
    expect(compCaps(TEAM, 6, special)).toEqual({ members: 26, storageBytes: 2000 * GIB });
  });

  it("bills a grant on a special range at the special minimum", () => {
    const special = create(PlatformSpecialTermsSchema, { minSeats: 2, maxSeats: 9, reason: "x" });
    const [grant] = compOffers([TEAM], special);
    expect(compCaps(grant, 2, special)).toEqual({ members: 2, storageBytes: 500 * GIB });
  });
});

describe("comp end date", () => {
  it("ends at the last second of the picked day in the operator's zone", () => {
    expect(endOfDayInstant("2026-12-31", "Europe/Berlin").toISOString()).toBe(
      "2026-12-31T22:59:59.000Z",
    );
    expect(endOfDayInstant("2026-07-01", "America/New_York").toISOString()).toBe(
      "2026-07-02T03:59:59.000Z",
    );
  });

  it("reads an instant back as the day it falls on in the zone", () => {
    const instant = endOfDayInstant("2027-01-15", "Asia/Tokyo");
    expect(dayInZone(instant, "Asia/Tokyo")).toBe("2027-01-15");
  });

  it("refuses a day before today and allows today", () => {
    const now = new Date("2026-12-11T10:00:00Z");
    expect(untilError("2026-12-10", "UTC", now)).toBe("Pick today or a later day.");
    expect(untilError("2026-12-11", "UTC", now)).toBeNull();
    expect(untilError("", "UTC", now)).toBeNull();
  });

  it("judges today on the zone's calendar, not UTC", () => {
    const lateEvening = new Date("2026-12-11T23:30:00Z");
    expect(untilError("2026-12-11", "Europe/Berlin", lateEvening)).toBe(
      "Pick today or a later day.",
    );
  });
});

describe("rows", () => {
  it("replaces the updated organization in place", () => {
    const rows = [account(), account({ organizationId: "org-2", organizationName: "Beta" })];
    const updated = account({ compPlan: BillingPlan.TEAM, compSeats: 5 });

    const next = replaceAccount(rows, updated);

    expect(next.map((row) => row.organizationId)).toEqual(["org-1", "org-2"]);
    expect(next[0].compSeats).toBe(5);
    expect(next[1]).toBe(rows[1]);
  });

  it("refreshes the loaded rows in place without dropping pages past the fresh ones", () => {
    const rows = [
      account(),
      account({ organizationId: "org-2", priceBehind: true }),
      account({ organizationId: "org-3" }),
    ];
    const fresh = [
      account({ organizationId: "org-2", priceBehind: false }),
      account({ organizationId: "org-9" }),
    ];

    const next = refreshAccounts(rows, fresh);

    expect(next.map((row) => row.organizationId)).toEqual(["org-1", "org-2", "org-3"]);
    expect(next[1].priceBehind).toBe(false);
    expect(next[0]).toBe(rows[0]);
    expect(next[2]).toBe(rows[2]);
  });

  it("fetches every loaded page for a background refresh, at most the server's page size", async () => {
    const pageSizes: number[] = [];
    const fetchPage = vi.fn(async (pageSize: number, cursor: string | undefined) => {
      pageSizes.push(pageSize);
      const start = cursor ? Number(cursor) : 0;
      const accounts = Array.from({ length: pageSize }, (_, index) =>
        account({ organizationId: `org-${start + index}` }),
      );
      return { accounts, nextCursor: String(start + pageSize), plans: [] };
    });

    const { accounts } = await fetchLoadedAccounts(fetchPage, 250, 50);

    expect(pageSizes).toEqual([200, 50]);
    expect(accounts).toHaveLength(250);
    expect(accounts[249].organizationId).toBe("org-249");
  });

  it("fetches one page for the plans when no rows are listed yet", async () => {
    const fetchPage = vi.fn(async () => ({ accounts: [], plans: ["offers"] }));

    const { last } = await fetchLoadedAccounts(fetchPage, 0, 50);

    expect(fetchPage).toHaveBeenCalledTimes(1);
    expect(fetchPage).toHaveBeenCalledWith(50, undefined);
    expect(last.plans).toEqual(["offers"]);
  });

  it("appends a page without repeating an organization already listed", () => {
    const rows = [account(), account({ organizationId: "org-2" })];
    const page = [account({ organizationId: "org-2" }), account({ organizationId: "org-3" })];

    expect(appendAccounts(rows, page).map((row) => row.organizationId)).toEqual([
      "org-1",
      "org-2",
      "org-3",
    ]);
  });
});

describe("refreshAfter", () => {
  it("reloads the plan counts after an organization action, without touching the rows", () => {
    expect(refreshAfter("organization")).toEqual({
      plans: true,
      accounts: false,
      afterJobs: false,
    });
  });

  it("refreshes the rows in place once after a publish without a raise", () => {
    expect(refreshAfter("published")).toEqual({ plans: false, accounts: true, afterJobs: false });
  });

  it("refreshes both again after the background jobs of a raise or a move all", () => {
    expect(refreshAfter("published_raise")).toEqual({
      plans: true,
      accounts: true,
      afterJobs: true,
    });
    expect(refreshAfter("moved_all")).toEqual({ plans: true, accounts: true, afterJobs: true });
  });
});

describe("followUpReload", () => {
  afterEach(() => vi.useRealTimers());

  it("reloads now and once more after the sweep had time to run, then stops", () => {
    vi.useFakeTimers();
    const reload = vi.fn();
    const follow = followUpReload(reload, 5_000);

    follow.trigger();
    expect(reload).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(4_999);
    expect(reload).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1);
    expect(reload).toHaveBeenCalledTimes(2);
    vi.advanceTimersByTime(60_000);
    expect(reload).toHaveBeenCalledTimes(2);
  });

  it("lets a newer publish replace the pending reload, and a cancel drop it", () => {
    vi.useFakeTimers();
    const reload = vi.fn();
    const follow = followUpReload(reload, 5_000);

    follow.trigger();
    vi.advanceTimersByTime(3_000);
    follow.trigger();
    vi.advanceTimersByTime(5_000);
    expect(reload).toHaveBeenCalledTimes(3);

    follow.trigger();
    follow.cancel();
    vi.advanceTimersByTime(10_000);
    expect(reload).toHaveBeenCalledTimes(4);
  });
});
