import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import { create, type MessageInitShape } from "@bufbuild/protobuf";
import { timestampFromDate } from "@bufbuild/protobuf/wkt";
import { BillingPlan, BillingStatus } from "@uniffy/proto/billing/v1/billing_pb";
import {
  PlatformBillingAccountSchema,
  PlatformCustomPriceSchema,
  PlatformSpecialTermsSchema,
} from "@uniffy/proto/superadmin/v1/platform_billing_pb";
import { ComplimentaryPill } from "@/features/billing/components/BillingPill";
import type { BillingPlanOfferInfo } from "@/features/billing/types/billing";
import { BillingTermsPointer } from "@/features/platform/components/BillingTermsPointer";
import { CompPlanDialog } from "@/features/platform/components/CompPlanDialog";
import { CustomPriceDialog } from "@/features/platform/components/CustomPriceDialog";
import { PlanHistoryDialog } from "@/features/platform/components/PlanHistoryDialog";
import { RaiseConfirm } from "@/features/platform/components/PublishTermsDialog";
import { SpecialTermsDialog } from "@/features/platform/components/SpecialTermsDialog";
import type { PlanTermsInfo, PlanTermsValues } from "@/features/platform/utils/planTerms";

vi.mock("@/components/ui/modal", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/components/ui/modal")>()),
  Modal: ({ children }: { children: ReactNode }) =>
    createElement("div", { role: "dialog" }, children),
}));

const GIB = 1024 ** 3;
const SET_AT = timestampFromDate(new Date("2026-12-12T10:00:00Z"));

const render = (node: ReactNode) => renderToStaticMarkup(createElement(MemoryRouter, {}, node));

const offer = (
  fields: Partial<BillingPlanOfferInfo> & Pick<BillingPlanOfferInfo, "plan" | "name">,
): BillingPlanOfferInfo => ({
  selfServe: true,
  minSeats: 5,
  maxSeats: 50,
  memberCap: null,
  storageBytes: 250 * GIB,
  storagePerSeat: true,
  unitAmount: 700,
  currency: "eur",
  available: true,
  customPrice: false,
  ...fields,
});

const PLANS = [
  offer({
    plan: "free",
    name: "Free",
    minSeats: 0,
    maxSeats: 0,
    memberCap: 5,
    storageBytes: 10 * GIB,
    storagePerSeat: false,
    unitAmount: null,
  }),
  offer({ plan: "team", name: "Team" }),
  offer({ plan: "business", name: "Business", maxSeats: 500, unitAmount: 1500 }),
];

const TEAM_TERMS: PlanTermsValues = {
  unitAmount: 700,
  minSeats: 5,
  maxSeats: 50,
  memberCap: null,
  storageGib: 250,
  storagePerSeat: true,
};

const account = (fields: MessageInitShape<typeof PlatformBillingAccountSchema> = {}) =>
  create(PlatformBillingAccountSchema, {
    organizationId: "org-1",
    organizationName: "Acme",
    organizationSlug: "acme",
    effectivePlan: BillingPlan.FREE,
    status: BillingStatus.NONE,
    activeMembers: 1,
    ...fields,
  });

describe("raise confirm", () => {
  it("states the before and after values and that a raise stays through later cuts", () => {
    const markup = render(
      createElement(RaiseConfirm, {
        planName: "Team",
        before: TEAM_TERMS,
        after: { ...TEAM_TERMS, unitAmount: 900, storageGib: 300 },
        currency: "eur",
        tenfold: false,
      }),
    );
    expect(markup).toContain('data-tone="warning"');
    expect(markup).toContain("This raises limits for every Team organization.");
    expect(markup).toContain(
      '<span class="font-medium">300 GB per seat, pooled</span> (was 250 GB per seat, pooled)',
    );
    expect(markup).not.toContain("Price");
    expect(markup).toContain("They keep them even if a later version lowers them again.");
  });

  it("turns destructive when a limit grows more than tenfold", () => {
    const markup = render(
      createElement(RaiseConfirm, {
        planName: "Team",
        before: TEAM_TERMS,
        after: { ...TEAM_TERMS, storageGib: 25000 },
        currency: "eur",
        tenfold: true,
      }),
    );
    expect(markup).toContain('data-tone="danger"');
    expect(markup).toContain("A limit grows more than tenfold. Check for a typo");
  });
});

describe("plan history", () => {
  it("states the rule every version from the pinned one to the current one follows", () => {
    const current = {
      version: 2,
      terms: TEAM_TERMS,
      stripePriceId: null,
      note: "",
      createdBy: null,
      createdAt: null,
    };
    const plan: PlanTermsInfo = {
      plan: "team",
      name: "Team",
      selfServe: true,
      soldPerSeat: true,
      current,
      history: [current],
      pinnedOlderCount: 0,
      priceBehindCount: 0,
    };
    const markup = render(
      createElement(PlanHistoryDialog, { plan, currency: "eur", onClose: vi.fn() }),
    );
    expect(markup).toContain(
      "Each organization gets the largest limits of every version from its own to the current one",
    );
    expect(markup).not.toContain("larger limits of its own version and the current one");
  });
});

describe("special terms dialog", () => {
  it("shows the terms in force with the day they were set, and caps the reason", () => {
    const markup = render(
      createElement(SpecialTermsDialog, {
        account: account({
          specialTerms: create(PlatformSpecialTermsSchema, {
            extraMembers: 20,
            reason: "Pilot",
            setAt: SET_AT,
          }),
        }),
        onClose: vi.fn(),
        onSaved: vi.fn(),
      }),
    );
    expect(markup).toContain("In force: 20 extra members. Set on Dec 12, 2026.");
    expect(markup).toContain('maxLength="500"');
  });
});

describe("custom price dialog", () => {
  it("shows the day each custom price was set, and caps the reason", () => {
    const markup = render(
      createElement(CustomPriceDialog, {
        account: account({
          customPrices: [
            create(PlatformCustomPriceSchema, {
              plan: BillingPlan.BUSINESS,
              unitAmount: 1200n,
              createdAt: SET_AT,
            }),
          ],
        }),
        plans: PLANS,
        onClose: vi.fn(),
        onSaved: vi.fn(),
      }),
    );
    expect(markup).toContain("Custom €12 since Dec 12, 2026. List €15.");
    expect(markup).toContain('maxLength="500"');
  });
});

describe("comp dialog", () => {
  it("never shows caps below Free for a grant on a small special range", () => {
    const markup = render(
      createElement(CompPlanDialog, {
        account: account({
          specialTerms: create(PlatformSpecialTermsSchema, {
            minSeats: 1,
            maxSeats: 3,
            reason: "Pilot",
          }),
        }),
        plans: PLANS,
        onClose: vi.fn(),
        onSaved: vi.fn(),
      }),
    );
    expect(markup).toContain("Caps become 5 members and");
    expect(markup).toContain('maxLength="500"');
  });
});

describe("platform labels", () => {
  it("names the comp plan and its version on the pill", () => {
    const markup = render(
      createElement(ComplimentaryPill, { until: null, planLabel: "Business v3" }),
    );
    expect(markup).toContain("Complimentary Business v3");
  });

  it("points a locked plan field at both billing routes", () => {
    const markup = render(
      createElement(BillingTermsPointer, {
        lead: "Billing sets the plan and member cap. To change them,",
        onNavigate: vi.fn(),
      }),
    );
    expect(markup).toContain("grant a complimentary plan or set special terms on the");
  });
});
