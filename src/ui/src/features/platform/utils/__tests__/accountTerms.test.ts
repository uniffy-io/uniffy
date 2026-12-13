import { describe, expect, it } from "vitest";
import { create, type MessageInitShape } from "@bufbuild/protobuf";
import { timestampFromDate } from "@bufbuild/protobuf/wkt";
import { BillingPlan, BillingStatus } from "@uniffy/proto/billing/v1/billing_pb";
import {
  PlatformBillingAccountSchema,
  PlatformCustomPriceSchema,
  PlatformSpecialTermsSchema,
  type PlatformBillingAccount,
} from "@uniffy/proto/superadmin/v1/platform_billing_pb";
import type { BillingPlanOfferInfo } from "@/features/billing/types/billing";
import {
  capsChangeLines,
  compPlanLabel,
  currentTermsCaps,
  customPriceFor,
  customPriceInfo,
  customPriceOptionText,
  customPricePlan,
  customPricesOf,
  effectivePlanLabel,
  freeCaps,
  hasExtras,
  hiddenSubscriptionLabel,
  moveTargetAmount,
  parseSpecialTermsDraft,
  pricedOffers,
  specialTermsDraft,
  specialTermsSetOn,
  specialTermsSummary,
  subscriptionPlan,
  type SpecialTermsDraft,
} from "@/features/platform/utils/accountTerms";
import { endOfDayInstant } from "@/features/platform/utils/billingAccounts";

const offer = (
  fields: Partial<BillingPlanOfferInfo> & Pick<BillingPlanOfferInfo, "plan" | "name">,
): BillingPlanOfferInfo => ({
  selfServe: true,
  minSeats: 5,
  maxSeats: 50,
  memberCap: null,
  storageBytes: 0,
  storagePerSeat: true,
  unitAmount: 700,
  currency: "eur",
  available: true,
  customPrice: false,
  ...fields,
});

const FREE = offer({ plan: "free", name: "Free", minSeats: 0, maxSeats: 0, unitAmount: null });
const TEAM = offer({ plan: "team", name: "Team" });
const BUSINESS = offer({ plan: "business", name: "Business", maxSeats: 500, unitAmount: 1500 });
const CATALOG = [FREE, TEAM, BUSINESS];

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

const customPrice = (plan: BillingPlan, unitAmount: bigint) =>
  create(PlatformCustomPriceSchema, { plan, unitAmount });

const NOW = new Date("2026-12-12T10:00:00Z");

const draft = (fields: Partial<SpecialTermsDraft> = {}): SpecialTermsDraft => ({
  extraMembers: "",
  extraStorageGib: "",
  minSeats: "",
  maxSeats: "",
  untilDay: "",
  ...fields,
});

describe("special terms form", () => {
  it("starts empty without special terms", () => {
    expect(specialTermsDraft(undefined, "UTC")).toEqual(draft());
  });

  it("starts from the terms in force, since saving replaces them", () => {
    const special = create(PlatformSpecialTermsSchema, {
      extraMembers: 20,
      minSeats: 2,
      maxSeats: 900,
      until: timestampFromDate(endOfDayInstant("2027-03-01", "Europe/Berlin")),
      reason: "Pilot",
    });
    expect(specialTermsDraft(special, "Europe/Berlin")).toEqual(
      draft({ extraMembers: "20", minSeats: "2", maxSeats: "900", untilDay: "2027-03-01" }),
    );
  });

  it("sends only the fields the operator filled in", () => {
    const parsed = parseSpecialTermsDraft(
      draft({ extraStorageGib: " 500 ", untilDay: "2027-03-01" }),
      "UTC",
      NOW,
    );
    expect(parsed.errors).toEqual({});
    expect(parsed.values).toEqual({
      extraMembers: undefined,
      extraStorageGib: 500,
      minSeats: undefined,
      maxSeats: undefined,
      until: new Date("2027-03-01T23:59:59.000Z"),
    });
  });

  it("takes extras of zero, as the server does", () => {
    expect(parseSpecialTermsDraft(draft({ extraMembers: "0" }), "UTC", NOW).values).toMatchObject({
      extraMembers: 0,
    });
  });

  it("refuses terms with nothing set", () => {
    expect(parseSpecialTermsDraft(draft({ untilDay: "2027-03-01" }), "UTC", NOW)).toEqual({
      values: null,
      errors: { terms: "Set extra members, extra storage or a seat range." },
    });
  });

  it("refuses negative or fractional extras", () => {
    const parsed = parseSpecialTermsDraft(
      draft({ extraMembers: "-1", extraStorageGib: "1.5" }),
      "UTC",
      NOW,
    );
    expect(parsed.values).toBeNull();
    expect(parsed.errors).toMatchObject({
      extraMembers: "Enter a whole number, 0 or more.",
      extraStorageGib: "Enter whole GB, 0 or more.",
    });
  });

  it("needs both seat bounds, at least 1, the minimum first", () => {
    expect(parseSpecialTermsDraft(draft({ minSeats: "3" }), "UTC", NOW).errors).toEqual({
      maxSeats: "Set both seat bounds or neither.",
    });
    expect(parseSpecialTermsDraft(draft({ maxSeats: "3" }), "UTC", NOW).errors).toEqual({
      minSeats: "Set both seat bounds or neither.",
    });
    expect(
      parseSpecialTermsDraft(draft({ minSeats: "9", maxSeats: "3" }), "UTC", NOW).errors,
    ).toEqual({ maxSeats: "The maximum cannot be below the minimum." });
    expect(
      parseSpecialTermsDraft(draft({ minSeats: "0", maxSeats: "3" }), "UTC", NOW).errors,
    ).toEqual({ minSeats: "Enter at least 1 seat." });
    expect(
      parseSpecialTermsDraft(draft({ minSeats: "3", maxSeats: "3" }), "UTC", NOW).values,
    ).toMatchObject({ minSeats: 3, maxSeats: 3 });
  });

  it("refuses an end date before today", () => {
    expect(
      parseSpecialTermsDraft(draft({ extraMembers: "1", untilDay: "2026-12-11" }), "UTC", NOW)
        .errors,
    ).toEqual({ untilDay: "Pick today or a later day." });
  });

  it("refuses extras and seats past the server's ceilings and takes them at the ceiling", () => {
    const over = draft({
      extraMembers: "100001",
      extraStorageGib: "1048577",
      minSeats: "100001",
      maxSeats: "100001",
    });
    expect(parseSpecialTermsDraft(over, "UTC", NOW)).toEqual({
      values: null,
      errors: {
        extraMembers: "Enter at most 100,000 extra members.",
        extraStorageGib: "Enter at most 1,048,576 GB.",
        minSeats: "Enter at most 100,000 seats.",
        maxSeats: "Enter at most 100,000 seats.",
      },
    });
    const atCeiling = draft({
      extraMembers: "100000",
      extraStorageGib: "1048576",
      minSeats: "100000",
      maxSeats: "100000",
    });
    expect(parseSpecialTermsDraft(atCeiling, "UTC", NOW).values).toMatchObject({
      extraMembers: 100_000,
      extraStorageGib: 1_048_576,
      minSeats: 100_000,
      maxSeats: 100_000,
    });
  });

  it("says when the terms in force were set", () => {
    const special = create(PlatformSpecialTermsSchema, {
      extraMembers: 20,
      reason: "Pilot",
      setAt: timestampFromDate(new Date("2026-12-12T10:00:00Z")),
    });
    expect(specialTermsSetOn(special)).toBe("Set on Dec 12, 2026.");
    expect(specialTermsSetOn(undefined)).toBeNull();
    expect(specialTermsSetOn(create(PlatformSpecialTermsSchema, { reason: "x" }))).toBeNull();
  });
});

describe("special terms summary", () => {
  it("names the extras, the seat range and the end date", () => {
    const special = create(PlatformSpecialTermsSchema, {
      extraMembers: 20,
      extraStorageGib: 500,
      minSeats: 10,
      maxSeats: 900,
      until: timestampFromDate(new Date("2027-03-01T12:00:00Z")),
      reason: "Pilot",
    });
    expect(hasExtras(special)).toBe(true);
    expect(specialTermsSummary(special)).toBe(
      "20 extra members, 500 GB extra storage, 10 to 900 seats until Mar 1, 2027",
    );
  });

  it("reads a seat range alone as no extras", () => {
    const special = create(PlatformSpecialTermsSchema, { minSeats: 1, maxSeats: 3, reason: "x" });
    expect(hasExtras(special)).toBe(false);
    expect(specialTermsSummary(special)).toBe("1 to 3 seats");
  });
});

describe("custom prices", () => {
  const priced = account({
    customPrices: [
      customPrice(BillingPlan.BUSINESS, 1200n),
      customPrice(BillingPlan.UNSPECIFIED, 1n),
    ],
  });

  it("reads the prices on plans this client knows", () => {
    expect(customPricesOf(priced)).toEqual([
      { plan: "business", unitAmount: 1200, createdAt: null },
    ]);
    expect(customPriceFor(priced, "business")).toBe(1200);
    expect(customPriceFor(priced, "team")).toBeNull();
  });

  it("reads the date a custom price was set", () => {
    const dated = account({
      customPrices: [
        create(PlatformCustomPriceSchema, {
          plan: BillingPlan.BUSINESS,
          unitAmount: 1200n,
          createdAt: timestampFromDate(new Date("2026-12-12T10:00:00Z")),
        }),
      ],
    });
    const info = customPriceInfo(dated, "business");
    expect(info).toEqual({
      plan: "business",
      unitAmount: 1200,
      createdAt: "2026-12-12T10:00:00.000Z",
    });
    expect(customPriceOptionText(BUSINESS, info)).toBe("Custom €12 since Dec 12, 2026. List €15.");
  });

  it("offers only plans sold per seat", () => {
    expect(pricedOffers(CATALOG).map((candidate) => candidate.plan)).toEqual(["team", "business"]);
  });

  it("opens on the subscribed plan, else a priced plan, else the first", () => {
    const offers = pricedOffers(CATALOG);
    const subscribed = account({
      effectivePlan: BillingPlan.TEAM,
      status: BillingStatus.ACTIVE,
      unitAmount: 700n,
    });
    expect(customPricePlan(subscribed, offers)).toBe("team");
    expect(customPricePlan(priced, offers)).toBe("business");
    expect(customPricePlan(account(), offers)).toBe("team");
    expect(customPricePlan(account(), [])).toBeUndefined();
  });

  it("describes each plan with its custom and list price", () => {
    expect(customPriceOptionText(TEAM, null)).toBe("List €7 per seat per month.");
    expect(
      customPriceOptionText(BUSINESS, { plan: "business", unitAmount: 1200, createdAt: null }),
    ).toBe("Custom €12. List €15.");
    expect(customPriceOptionText({ ...TEAM, unitAmount: null }, null)).toBe("No list price yet.");
  });
});

describe("move to current price", () => {
  it("knows the subscription's plan even while a comp is in force", () => {
    const paying = {
      effectivePlan: BillingPlan.TEAM,
      subscriptionPlan: BillingPlan.TEAM,
      status: BillingStatus.ACTIVE,
      unitAmount: 600n,
    };
    expect(subscriptionPlan(account(paying))).toBe("team");
    expect(
      subscriptionPlan(
        account({
          ...paying,
          effectivePlan: BillingPlan.BUSINESS,
          compPlan: BillingPlan.BUSINESS,
        }),
      ),
    ).toBe("team");
    expect(subscriptionPlan(account({ effectivePlan: BillingPlan.TEAM }))).toBeNull();
  });

  it("moves to the custom price when set, else the list price, comp or not", () => {
    const paying = {
      effectivePlan: BillingPlan.TEAM,
      subscriptionPlan: BillingPlan.TEAM,
      status: BillingStatus.ACTIVE,
      unitAmount: 600n,
      priceBehind: true,
    };
    expect(moveTargetAmount(account(paying), CATALOG)).toBe(700);
    expect(
      moveTargetAmount(
        account({ ...paying, customPrices: [customPrice(BillingPlan.TEAM, 550n)] }),
        CATALOG,
      ),
    ).toBe(550);
    expect(
      moveTargetAmount(
        account({ ...paying, effectivePlan: BillingPlan.BUSINESS, compPlan: BillingPlan.BUSINESS }),
        CATALOG,
      ),
    ).toBe(700);
    expect(moveTargetAmount(account(), CATALOG)).toBeNull();
  });
});

describe("caps once the current terms apply", () => {
  const GIB = 1024 ** 3;
  const team = offer({ plan: "team", name: "Team", storageBytes: 250 * GIB });
  const paying = {
    effectivePlan: BillingPlan.TEAM,
    subscriptionPlan: BillingPlan.TEAM,
    status: BillingStatus.ACTIVE,
    effectiveSeats: 5,
    maxMembers: 5,
    storageQuotaBytes: BigInt(1500 * GIB),
  };

  it("shows a raise kept from an older version falling to the current storage", () => {
    expect(currentTermsCaps(account(paying), [FREE, team])).toEqual({
      membersBefore: 5,
      membersAfter: 5,
      storageBytesBefore: 1500 * GIB,
      storageBytesAfter: 1250 * GIB,
    });
  });

  it("keeps an admin's lower quota, bills the current minimum and adds the extras", () => {
    const change = currentTermsCaps(
      account({
        ...paying,
        effectiveSeats: 3,
        maxMembers: 23,
        storageQuotaBytes: BigInt(100 * GIB),
        specialTerms: create(PlatformSpecialTermsSchema, { extraMembers: 20, reason: "pilot" }),
      }),
      [FREE, team],
    );
    expect(change).toMatchObject({ membersAfter: 25, storageBytesAfter: 100 * GIB });
  });

  it("never puts the caps below Free, even with a special range under the plan's", () => {
    const free = offer({
      plan: "free",
      name: "Free",
      minSeats: 0,
      maxSeats: 0,
      memberCap: 5,
      storageBytes: 10 * GIB,
      storagePerSeat: false,
      unitAmount: null,
    });
    expect(freeCaps([free, team])).toEqual({ members: 5, storageBytes: 10 * GIB });
    const change = currentTermsCaps(
      account({
        ...paying,
        effectiveSeats: 1,
        maxMembers: 1,
        specialTerms: create(PlatformSpecialTermsSchema, {
          minSeats: 1,
          maxSeats: 3,
          reason: "pilot",
        }),
      }),
      [free, team],
    );
    expect(change).toMatchObject({ membersAfter: 5, storageBytesAfter: 250 * GIB });
  });

  it("cannot tell beside a comp, on a lapsed subscription or without a quota", () => {
    const plans = [FREE, team];
    expect(currentTermsCaps(account({ ...paying, compPlan: BillingPlan.BUSINESS }), plans)).toBe(
      null,
    );
    expect(currentTermsCaps(account({ ...paying, effectivePlan: BillingPlan.FREE }), plans)).toBe(
      null,
    );
    expect(currentTermsCaps(account({ ...paying, storageQuotaBytes: undefined }), plans)).toBe(
      null,
    );
  });

  it("words each cap as before and after", () => {
    expect(
      capsChangeLines({
        membersBefore: 5,
        membersAfter: 5,
        storageBytesBefore: 1500 * GIB,
        storageBytesAfter: 1250 * GIB,
      }),
    ).toEqual([
      { label: "Members", before: "5", after: "5" },
      { label: "Storage", before: "1.5 TB", after: "1.2 TB" },
    ]);
  });
});

describe("pinned versions", () => {
  const plans = [FREE, TEAM, BUSINESS];

  it("names the subscribed plan with the version it holds", () => {
    const paying = account({
      effectivePlan: BillingPlan.TEAM,
      subscriptionPlan: BillingPlan.TEAM,
      status: BillingStatus.ACTIVE,
      termsVersion: 4,
    });
    expect(effectivePlanLabel(paying, plans)).toBe("Team v4");
    expect(hiddenSubscriptionLabel(paying, plans)).toBeNull();
    expect(compPlanLabel(paying, plans)).toBeNull();
  });

  it("names Free with its version without a subscription, and the plan alone when unknown", () => {
    expect(effectivePlanLabel(account({ termsVersion: 2 }), plans)).toBe("Free v2");
    expect(effectivePlanLabel(account(), plans)).toBe("Free");
  });

  it("gives the comp its own version and shows a subscription the comp hides", () => {
    const comped = account({
      effectivePlan: BillingPlan.BUSINESS,
      subscriptionPlan: BillingPlan.TEAM,
      status: BillingStatus.ACTIVE,
      compPlan: BillingPlan.BUSINESS,
      termsVersion: 4,
      compTermsVersion: 3,
    });
    expect(effectivePlanLabel(comped, plans)).toBe("Business v3");
    expect(compPlanLabel(comped, plans)).toBe("Business v3");
    expect(hiddenSubscriptionLabel(comped, plans)).toBe("Team v4");
  });

  it("shows a lapsed subscription beside the Free plan the caps follow", () => {
    const unpaid = account({
      effectivePlan: BillingPlan.FREE,
      subscriptionPlan: BillingPlan.TEAM,
      status: BillingStatus.UNPAID,
      termsVersion: 4,
    });
    expect(effectivePlanLabel(unpaid, plans)).toBe("Free");
    expect(hiddenSubscriptionLabel(unpaid, plans)).toBe("Team v4");
  });
});
