import { describe, expect, it } from "vitest";
import type { BillingPlanOfferInfo } from "@/features/billing/types/billing";
import {
  compareCaps,
  entitledCaps,
  offerCapsTerms,
  spanCaps,
  versionCaps,
  type CapsTerms,
} from "@/features/billing/utils/caps";

const GIB = 1024 ** 3;

const team = (fields: Partial<CapsTerms> = {}): CapsTerms => ({
  minSeats: 5,
  memberCap: null,
  storageBytes: 250 * GIB,
  storagePerSeat: true,
  ...fields,
});

const FREE: CapsTerms = {
  minSeats: null,
  memberCap: 5,
  storageBytes: 10 * GIB,
  storagePerSeat: false,
};

describe("versionCaps", () => {
  it("bills a version at least its own minimum", () => {
    expect(versionCaps(team(), 3)).toEqual({ members: 5, storageBytes: 1250 * GIB });
    expect(versionCaps(team(), 8)).toEqual({ members: 8, storageBytes: 2000 * GIB });
  });

  it("takes the special minimum instead of the version's when a special range is set", () => {
    const special = { minSeats: 2, maxSeats: 900 };
    expect(versionCaps(team(), 3, special)).toEqual({ members: 3, storageBytes: 750 * GIB });
    expect(versionCaps(team(), 3, { minSeats: 2 })).toEqual({
      members: 5,
      storageBytes: 1250 * GIB,
    });
  });

  it("keeps a flat pool and the member cap on Free", () => {
    expect(versionCaps(FREE, 40)).toEqual({ members: 5, storageBytes: 10 * GIB });
  });

  it("reads an offer sold per seat with its minimum, and Free without one", () => {
    const offer: BillingPlanOfferInfo = {
      plan: "free",
      name: "Free",
      selfServe: false,
      minSeats: 0,
      maxSeats: 0,
      memberCap: 5,
      storageBytes: 10 * GIB,
      storagePerSeat: false,
      unitAmount: null,
      currency: "eur",
      available: false,
      customPrice: false,
    };
    expect(offerCapsTerms(offer)).toEqual(FREE);
    expect(offerCapsTerms({ ...offer, plan: "team", minSeats: 5, maxSeats: 50 }).minSeats).toBe(5);
  });
});

describe("spanCaps", () => {
  it("keeps a lower minimum from cutting caps an older version gave at its own floor", () => {
    const versions = [team(), team({ minSeats: 3 })];
    expect(spanCaps(versions, 3)).toEqual({ members: 5, storageBytes: 1250 * GIB });
  });

  it("keeps a raise through a later cut", () => {
    const versions = [team(), team({ storageBytes: 400 * GIB }), team({ storageBytes: 200 * GIB })];
    expect(spanCaps(versions, 5).storageBytes).toBe(2000 * GIB);
    expect(spanCaps(versions.slice(2), 5).storageBytes).toBe(1000 * GIB);
  });
});

describe("entitledCaps", () => {
  it("never goes below Free and adds the extras on top", () => {
    const special = { minSeats: 1, maxSeats: 3, extraMembers: 2, extraStorageGib: 10 };
    const free = versionCaps(FREE, 0);
    expect(entitledCaps([team()], 1, special)).toEqual({ members: 3, storageBytes: 260 * GIB });
    expect(entitledCaps([team()], 1, special, free)).toEqual({
      members: 7,
      storageBytes: 260 * GIB,
    });
  });

  it("reads unset extras from the proto and null extras from the slice alike", () => {
    expect(entitledCaps([team()], 6, { extraMembers: null })).toEqual({
      members: 6,
      storageBytes: 1500 * GIB,
    });
    expect(entitledCaps([team()], 6, {})).toEqual({ members: 6, storageBytes: 1500 * GIB });
  });
});

describe("compareCaps", () => {
  it("treats a lower minimum or a higher maximum alone as no cap change", () => {
    expect(compareCaps(team(), team({ minSeats: 3 }))).toEqual({
      raised: false,
      cut: false,
      tenfold: false,
    });
  });

  it("counts a higher minimum as a raise for organizations below it", () => {
    expect(compareCaps(team(), team({ minSeats: 10 }))).toEqual({
      raised: true,
      cut: false,
      tenfold: false,
    });
  });

  it("tells more and less storage apart, and a switch to a flat pool as both", () => {
    expect(compareCaps(team(), team({ storageBytes: 300 * GIB }))).toMatchObject({
      raised: true,
      cut: false,
    });
    expect(compareCaps(team(), team({ storageBytes: 200 * GIB }))).toMatchObject({
      raised: false,
      cut: true,
    });
    expect(
      compareCaps(team(), team({ storagePerSeat: false, storageBytes: 5000 * GIB })),
    ).toMatchObject({ raised: true, cut: true });
  });

  it("compares Free by its member cap and pool", () => {
    expect(compareCaps(FREE, { ...FREE, memberCap: 3 })).toMatchObject({ cut: true });
    expect(compareCaps(FREE, { ...FREE, storageBytes: 20 * GIB })).toMatchObject({
      raised: true,
    });
  });

  it("flags growth past tenfold only", () => {
    expect(compareCaps(team(), team({ storageBytes: 2500 * GIB })).tenfold).toBe(false);
    expect(compareCaps(team(), team({ storageBytes: 2600 * GIB })).tenfold).toBe(true);
    expect(compareCaps(FREE, { ...FREE, memberCap: 51 }).tenfold).toBe(true);
    expect(compareCaps(team(), team({ minSeats: 51 })).tenfold).toBe(true);
  });

  it("counts a raise for an organization an operator holds below the plan's minimum", () => {
    // 1000 GB flat gives less than 250 GB per seat at the minimum of 5, but more at 1 to 3 seats.
    const flat = team({ storagePerSeat: false, storageBytes: 1000 * GIB });
    expect(compareCaps(team(), flat)).toEqual({ raised: true, cut: true, tenfold: false });
    expect(compareCaps(team(), team({ minSeats: 3 })).raised).toBe(false);
  });
});
