import { describe, expect, it } from "vitest";
import { create } from "@bufbuild/protobuf";
import { timestampFromDate } from "@bufbuild/protobuf/wkt";
import { BillingPlan } from "@uniffy/proto/billing/v1/billing_pb";
import {
  ListPlanTermsResponseSchema,
  PlanTermsSchema,
  PlanTermsSummarySchema,
  PlanTermsVersionSchema,
} from "@uniffy/proto/superadmin/v1/platform_billing_pb";
import {
  capsAtMinimum,
  describeTerms,
  limitChanges,
  moveAllOutcome,
  minimumCapsLine,
  olderVersionGivesMore,
  parseBoundedWhole,
  parsePrice,
  parseTermsDraft,
  planBelowFree,
  planTermsListFromProto,
  replacePlanTerms,
  sameTerms,
  seatRangeNarrowed,
  termsChanges,
  termsComparison,
  termsCut,
  termsDraft,
  termsRaise,
  termsToProto,
  versionOrigin,
  type PlanTermsInfo,
  type PlanTermsValues,
} from "@/features/platform/utils/planTerms";

const GIB = 1024 ** 3;

const TEAM_TERMS: PlanTermsValues = {
  unitAmount: 700,
  minSeats: 5,
  maxSeats: 50,
  memberCap: null,
  storageGib: 250,
  storagePerSeat: true,
};

const FREE_TERMS: PlanTermsValues = {
  unitAmount: null,
  minSeats: null,
  maxSeats: null,
  memberCap: 5,
  storageGib: 10,
  storagePerSeat: false,
};

function planInfo(
  plan: PlanTermsInfo["plan"],
  terms: PlanTermsValues,
  overrides: Partial<PlanTermsInfo> = {},
): PlanTermsInfo {
  const current = {
    version: 1,
    terms,
    stripePriceId: null,
    note: "",
    createdBy: null,
    createdAt: null,
  };
  return {
    plan,
    name: plan === "free" ? "Free" : plan === "team" ? "Team" : "Business",
    selfServe: plan !== "free",
    soldPerSeat: plan !== "free",
    current,
    history: [current],
    pinnedOlderCount: 0,
    priceBehindCount: 0,
    ...overrides,
  };
}

const FREE = planInfo("free", FREE_TERMS);
const TEAM = planInfo("team", TEAM_TERMS);
const BUSINESS = planInfo("business", { ...TEAM_TERMS, unitAmount: 1500, storageGib: 1024 });
const PLANS = [FREE, TEAM, BUSINESS];

describe("planTermsListFromProto", () => {
  it("reads every plan with its history and counts into plain values", () => {
    const v2 = create(PlanTermsVersionSchema, {
      plan: BillingPlan.TEAM,
      version: 2,
      terms: create(PlanTermsSchema, {
        unitAmount: 800n,
        minSeats: 5,
        maxSeats: 60,
        storageGib: 300,
        storagePerSeat: true,
      }),
      stripePriceId: "price_2",
      note: "More storage",
      createdBy: "Ana",
      createdAt: timestampFromDate(new Date("2026-12-12T10:00:00Z")),
    });
    const v1 = create(PlanTermsVersionSchema, {
      plan: BillingPlan.TEAM,
      version: 1,
      terms: create(PlanTermsSchema, { unitAmount: 700n, minSeats: 5, maxSeats: 50 }),
    });
    const response = create(ListPlanTermsResponseSchema, {
      currency: "eur",
      plans: [
        create(PlanTermsSummarySchema, {
          plan: BillingPlan.TEAM,
          name: "Team",
          selfServe: true,
          soldPerSeat: true,
          current: v2,
          history: [v2, v1],
          pinnedOlderCount: 3,
          priceBehindCount: 2,
        }),
        create(PlanTermsSummarySchema, {
          plan: BillingPlan.UNSPECIFIED,
          name: "Later",
          current: v1,
        }),
        create(PlanTermsSummarySchema, { plan: BillingPlan.FREE, name: "Free" }),
      ],
    });

    const list = planTermsListFromProto(response);

    expect(list.currency).toBe("eur");
    expect(list.plans).toHaveLength(1);
    const [team] = list.plans;
    expect(team).toMatchObject({
      plan: "team",
      soldPerSeat: true,
      pinnedOlderCount: 3,
      priceBehindCount: 2,
    });
    expect(team.current).toEqual({
      version: 2,
      terms: {
        unitAmount: 800,
        minSeats: 5,
        maxSeats: 60,
        memberCap: null,
        storageGib: 300,
        storagePerSeat: true,
      },
      stripePriceId: "price_2",
      note: "More storage",
      createdBy: "Ana",
      createdAt: "2026-12-12T10:00:00.000Z",
    });
    expect(team.history.map((entry) => entry.version)).toEqual([2, 1]);
    expect(team.history[1]).toMatchObject({
      stripePriceId: null,
      createdBy: null,
      createdAt: null,
    });
  });

  it("sends terms back with unset fields left unset", () => {
    expect(termsToProto(FREE_TERMS)).toEqual({
      unitAmount: undefined,
      minSeats: undefined,
      maxSeats: undefined,
      memberCap: 5,
      storageGib: 10,
      storagePerSeat: false,
    });
    expect(termsToProto(TEAM_TERMS).unitAmount).toBe(700n);
  });

  it("replaces one plan in place", () => {
    const updated = { ...TEAM, pinnedOlderCount: 9 };
    const next = replacePlanTerms(PLANS, updated);
    expect(next.map((plan) => plan.plan)).toEqual(["free", "team", "business"]);
    expect(next[1].pinnedOlderCount).toBe(9);
    expect(next[0]).toBe(FREE);
  });
});

describe("describeTerms", () => {
  it("lists price, seats and pooled storage for a paid plan", () => {
    expect(describeTerms(TEAM_TERMS, "eur")).toEqual([
      { label: "Price", value: "€7 per seat per month" },
      { label: "Seats", value: "5 to 50" },
      { label: "Storage", value: "250 GB per seat, pooled" },
    ]);
  });

  it("lists the member cap and flat storage for Free", () => {
    expect(describeTerms(FREE_TERMS, "eur")).toEqual([
      { label: "Members", value: "Up to 5" },
      { label: "Storage", value: "10 GB for the organization" },
    ]);
  });

  it("says where a version came from", () => {
    expect(versionOrigin(TEAM.current)).toBe("Shipped default.");
    const published = {
      ...TEAM.current,
      createdAt: "2026-12-12T12:00:00.000Z",
      createdBy: "Ana",
    };
    expect(versionOrigin(published)).toBe("Since Dec 12, 2026, published by Ana.");
    expect(versionOrigin({ ...published, createdBy: null })).toBe("Since Dec 12, 2026.");
  });
});

describe("changes", () => {
  it("lists only the terms that differ", () => {
    const after = { ...TEAM_TERMS, unitAmount: 800, storageGib: 300 };
    expect(termsChanges(TEAM_TERMS, after, "eur")).toEqual([
      { label: "Price", before: "€7 per seat per month", after: "€8 per seat per month" },
      { label: "Storage", before: "250 GB per seat, pooled", after: "300 GB per seat, pooled" },
    ]);
    expect(termsChanges(TEAM_TERMS, TEAM_TERMS, "eur")).toEqual([]);
  });

  it("tells a raise from a cut", () => {
    const more = { ...TEAM_TERMS, storageGib: 300, maxSeats: 60, minSeats: 3 };
    expect(termsRaise(TEAM_TERMS, more)).toBe(true);
    expect(termsCut(TEAM_TERMS, more)).toBe(false);

    const less = { ...TEAM_TERMS, storageGib: 200 };
    expect(termsCut(TEAM_TERMS, less)).toBe(true);
    expect(termsRaise(TEAM_TERMS, less)).toBe(false);
  });

  it("counts a smaller Free cap as a cut", () => {
    expect(termsCut(FREE_TERMS, { ...FREE_TERMS, memberCap: 3 })).toBe(true);
    expect(termsRaise(FREE_TERMS, { ...FREE_TERMS, memberCap: 3 })).toBe(false);
  });

  it("moves no cap with a lower minimum or a higher maximum", () => {
    const wider = { ...TEAM_TERMS, minSeats: 3, maxSeats: 60 };
    expect(termsRaise(TEAM_TERMS, wider)).toBe(false);
    expect(termsCut(TEAM_TERMS, wider)).toBe(false);
    expect(seatRangeNarrowed(TEAM_TERMS, wider)).toBe(false);
  });

  it("raises the caps of organizations below a higher minimum, and narrows the range", () => {
    const higherMinimum = { ...TEAM_TERMS, minSeats: 10 };
    expect(termsRaise(TEAM_TERMS, higherMinimum)).toBe(true);
    expect(termsCut(TEAM_TERMS, higherMinimum)).toBe(false);
    expect(seatRangeNarrowed(TEAM_TERMS, higherMinimum)).toBe(true);

    const lowerMaximum = { ...TEAM_TERMS, maxSeats: 40 };
    expect(termsCut(TEAM_TERMS, lowerMaximum)).toBe(false);
    expect(seatRangeNarrowed(TEAM_TERMS, lowerMaximum)).toBe(true);
  });

  it("flags a cap that grows more than tenfold", () => {
    expect(termsComparison(TEAM_TERMS, { ...TEAM_TERMS, storageGib: 2500 }).tenfold).toBe(false);
    expect(termsComparison(TEAM_TERMS, { ...TEAM_TERMS, storageGib: 25000 }).tenfold).toBe(true);
    expect(termsComparison(FREE_TERMS, { ...FREE_TERMS, memberCap: 500 }).tenfold).toBe(true);
  });

  it("lists the limit changes without the price for the raise confirm", () => {
    const after = { ...TEAM_TERMS, unitAmount: 900, storageGib: 300 };
    expect(limitChanges(TEAM_TERMS, after, "eur")).toEqual([
      { label: "Storage", before: "250 GB per seat, pooled", after: "300 GB per seat, pooled" },
    ]);
  });

  it("knows when an older version gives more than the current one", () => {
    const version = (number: number, terms: PlanTermsValues) => ({
      ...TEAM.current,
      version: number,
      terms,
    });
    const raisedThenCut = planInfo("team", TEAM_TERMS, {
      current: version(3, TEAM_TERMS),
      history: [
        version(3, TEAM_TERMS),
        version(2, { ...TEAM_TERMS, storageGib: 400 }),
        version(1, TEAM_TERMS),
      ],
    });
    expect(olderVersionGivesMore(raisedThenCut)).toBe(true);

    const onlyRaises = planInfo("team", TEAM_TERMS, {
      current: version(2, TEAM_TERMS),
      history: [version(2, TEAM_TERMS), version(1, { ...TEAM_TERMS, minSeats: 3 })],
    });
    expect(olderVersionGivesMore(onlyRaises)).toBe(false);
  });

  it("treats flat storage after per seat storage as a cut, and a price change as neither", () => {
    expect(termsCut(TEAM_TERMS, { ...TEAM_TERMS, storagePerSeat: false, storageGib: 5000 })).toBe(
      true,
    );
    const pricier = { ...TEAM_TERMS, unitAmount: 900 };
    expect(termsCut(TEAM_TERMS, pricier)).toBe(false);
    expect(termsRaise(TEAM_TERMS, pricier)).toBe(false);
    expect(sameTerms(TEAM_TERMS, pricier)).toBe(false);
    expect(sameTerms(TEAM_TERMS, { ...TEAM_TERMS })).toBe(true);
  });
});

describe("caps at the minimum", () => {
  it("multiplies per seat storage by the fewest seats", () => {
    expect(capsAtMinimum(TEAM_TERMS)).toEqual({
      seats: 5,
      members: 5,
      storageBytes: 1250 * GIB,
    });
    expect(minimumCapsLine("Team", TEAM_TERMS)).toBe(
      "At the minimum of 5 seats an organization gets 5 members and 1.2 TB of storage.",
    );
  });

  it("keeps a flat pool and the member cap on Free", () => {
    expect(capsAtMinimum(FREE_TERMS)).toEqual({ seats: null, members: 5, storageBytes: 10 * GIB });
    expect(minimumCapsLine("Free", FREE_TERMS)).toBe(
      "Every Free organization gets up to 5 members and 10 GB of storage.",
    );
  });
});

describe("planBelowFree", () => {
  it("passes terms that keep every paid plan at or above Free", () => {
    expect(planBelowFree(PLANS, "team", { ...TEAM_TERMS, storageGib: 2 })).toBeNull();
  });

  it("names the paid plan a smaller minimum would push below Free", () => {
    expect(planBelowFree(PLANS, "team", { ...TEAM_TERMS, minSeats: 4 })?.plan).toBe("team");
    expect(planBelowFree(PLANS, "team", { ...TEAM_TERMS, storageGib: 1 })?.plan).toBe("team");
  });

  it("checks every paid plan against a raised Free", () => {
    expect(planBelowFree(PLANS, "free", { ...FREE_TERMS, memberCap: 6 })?.plan).toBe("team");
    expect(planBelowFree(PLANS, "free", { ...FREE_TERMS, storageGib: 1300 })?.plan).toBe("team");
  });
});

describe("terms form", () => {
  it("starts from the current terms", () => {
    expect(termsDraft(TEAM_TERMS, "eur")).toEqual({
      price: "7.00",
      minSeats: "5",
      maxSeats: "50",
      memberCap: "",
      storageGib: "250",
      storagePerSeat: true,
    });
    expect(termsDraft(FREE_TERMS, "eur")).toMatchObject({ price: "", memberCap: "5" });
  });

  it("reads a paid draft back into terms", () => {
    const draft = { ...termsDraft(TEAM_TERMS, "eur"), price: "8,50", storagePerSeat: false };
    expect(parseTermsDraft(draft, true, "eur")).toEqual({
      terms: { ...TEAM_TERMS, unitAmount: 850, storagePerSeat: false },
      errors: {},
    });
  });

  it("refuses a free price, a reversed range and fractional storage", () => {
    const draft = {
      ...termsDraft(TEAM_TERMS, "eur"),
      price: "0",
      minSeats: "10",
      maxSeats: "5",
      storageGib: "2.5",
    };
    expect(parseTermsDraft(draft, true, "eur")).toEqual({
      terms: null,
      errors: {
        price: "Enter a price above zero.",
        maxSeats: "The maximum cannot be below the minimum.",
        storageGib: "Enter whole GB, 0 or more.",
      },
    });
  });

  it("refuses an empty or zero seat bound", () => {
    const draft = { ...termsDraft(TEAM_TERMS, "eur"), minSeats: "0", maxSeats: "" };
    expect(parseTermsDraft(draft, true, "eur").errors).toEqual({
      minSeats: "Enter at least 1 seat.",
      maxSeats: "Enter at least 1 seat.",
    });
  });

  it("reads Free as a member cap and flat storage, ignoring price and seats", () => {
    const draft = { ...termsDraft(FREE_TERMS, "eur"), price: "9", memberCap: "7" };
    expect(parseTermsDraft(draft, false, "eur")).toEqual({
      terms: { ...FREE_TERMS, memberCap: 7 },
      errors: {},
    });
    expect(parseTermsDraft({ ...draft, memberCap: "0" }, false, "eur").errors).toEqual({
      memberCap: "Enter at least 1 member.",
    });
  });

  it("takes whole numbers within the bounds only", () => {
    const bounds = { min: 1, max: 100, low: "Too low.", unit: "seats" };
    expect(parseBoundedWhole(" 12 ", bounds)).toEqual({ value: 12, error: null });
    expect(parseBoundedWhole("", bounds)).toEqual({ value: null, error: "Too low." });
    expect(parseBoundedWhole("-1", bounds).error).toBe("Too low.");
    expect(parseBoundedWhole("1e3", bounds).error).toBe("Too low.");
    expect(parseBoundedWhole("0", bounds).error).toBe("Too low.");
    expect(parseBoundedWhole("2147483648", bounds)).toEqual({
      value: null,
      error: "Enter at most 100 seats.",
    });
  });

  it("refuses terms past the server's ceilings and takes them at the ceiling", () => {
    const paid = {
      ...termsDraft(TEAM_TERMS, "eur"),
      price: "1000000",
      minSeats: "100001",
      maxSeats: "100001",
      storageGib: "65537",
    };
    expect(parseTermsDraft(paid, true, "eur")).toEqual({
      terms: null,
      errors: {
        price: "Enter at most €999,999.99.",
        minSeats: "Enter at most 100,000 seats.",
        maxSeats: "Enter at most 100,000 seats.",
        storageGib: "Enter at most 65,536 GB.",
      },
    });
    const atCeiling = {
      ...paid,
      price: "999999.99",
      minSeats: "100000",
      maxSeats: "100000",
      storageGib: "65536",
    };
    expect(parseTermsDraft(atCeiling, true, "eur").terms).toMatchObject({
      unitAmount: 99_999_999,
      minSeats: 100_000,
      maxSeats: 100_000,
      storageGib: 65_536,
    });

    const free = { ...termsDraft(FREE_TERMS, "eur"), memberCap: "100001" };
    expect(parseTermsDraft(free, false, "eur").errors).toEqual({
      memberCap: "Enter at most 100,000 members.",
    });
    expect(parseTermsDraft({ ...free, memberCap: "100000" }, false, "eur").terms?.memberCap).toBe(
      100_000,
    );
  });

  it("words the price ceiling in the catalog currency", () => {
    expect(parsePrice("12.50", "eur")).toEqual({ value: 1250, error: null });
    expect(parsePrice("0", "eur").error).toBe("Enter a price above zero.");
    expect(parsePrice("1000000", "eur").error).toBe("Enter at most €999,999.99.");
  });
});

describe("moveAllOutcome", () => {
  it("says how many subscriptions move and when", () => {
    expect(moveAllOutcome(2, "Team", false)).toBe(
      "2 subscriptions on Team will move at the next renewal",
    );
    expect(moveAllOutcome(1, "Team", true)).toBe(
      "1 subscription on Team will move at the next renewal. The current limits apply as each move runs",
    );
  });

  it("tells a repeat confirm that the earlier moves still run", () => {
    expect(moveAllOutcome(0, "Team", false)).toBe(
      "No new moves on Team. Moves queued earlier still run",
    );
  });
});
