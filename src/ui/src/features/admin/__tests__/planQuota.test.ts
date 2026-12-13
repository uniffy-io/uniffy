import { describe, expect, it } from "vitest";
import { initialOrgQuota, planQuotaRefusal } from "@/features/admin/components/storage/planQuota";

const GIB = 1024 ** 3;

describe("initialOrgQuota", () => {
  it("keeps the stored quota when no plan caps storage", () => {
    expect(initialOrgQuota(null, null)).toBeNull();
    expect(initialOrgQuota(500 * GIB, null)).toBe(500 * GIB);
  });

  it("starts at the plan cap when the stored quota is unlimited or above it", () => {
    expect(initialOrgQuota(null, 10 * GIB)).toBe(10 * GIB);
    expect(initialOrgQuota(50 * GIB, 10 * GIB)).toBe(10 * GIB);
  });

  it("keeps a quota the admin lowered below the plan cap", () => {
    expect(initialOrgQuota(5 * GIB, 10 * GIB)).toBe(5 * GIB);
  });
});

describe("planQuotaRefusal", () => {
  it("accepts anything when no plan caps storage", () => {
    expect(planQuotaRefusal(null, null)).toBeNull();
    expect(planQuotaRefusal(900 * GIB, null)).toBeNull();
  });

  it("accepts the cap and anything below it", () => {
    expect(planQuotaRefusal(10 * GIB, 10 * GIB)).toBeNull();
    expect(planQuotaRefusal(1 * GIB, 10 * GIB)).toBeNull();
  });

  it("refuses unlimited and anything above the cap", () => {
    expect(planQuotaRefusal(null, 10 * GIB)).toBe("Your plan allows up to 10 GB.");
    expect(planQuotaRefusal(10 * GIB + 1, 10 * GIB)).toBe("Your plan allows up to 10 GB.");
  });
});
