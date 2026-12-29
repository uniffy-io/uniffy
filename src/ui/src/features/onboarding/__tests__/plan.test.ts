import { createElement, type ComponentProps, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { StepActions } from "@/features/onboarding/components/StepFrame";
import type {
  BillingAccountInfo,
  BillingPlanOfferInfo,
  BillingUsageInfo,
} from "@/features/billing/types/billing";
import type { ActivationPhase } from "@/features/billing/utils/checkoutReturn";
import { PlanStep } from "@/features/onboarding/components/steps/PlanStep";
import { launchPlanLabel, teamSeats, teamSeatsNote } from "@/features/onboarding/plan";
import { ONBOARDING_STEPS, shownStep, stepsFor } from "@/features/onboarding/steps";

const mocks = vi.hoisted(() => ({
  enabled: true as boolean | null,
  billing: null as Record<string, unknown> | null,
  phase: "idle" as ActivationPhase,
  canceled: false,
  checkout: vi.fn(),
  actions: null as ComponentProps<typeof StepActions> | null,
}));

vi.mock("@connectrpc/connect-web", () => ({ createConnectTransport: () => ({}) }));
vi.mock("@/config/env", () => ({ env: { apiBaseUrl: "http://test" } }));
vi.mock("@/shared/crypto/storageEncryption", () => ({
  ENCRYPTION_SEED_MISSING_EVENT: "seed-missing",
  ENCRYPTION_WIPING_EVENT: "wiping",
  forgetStorageKey: vi.fn(),
  isStorageEncryptionSupported: () => false,
  registerEncryptedDatabase: vi.fn(),
}));
vi.mock("@/features/billing/hooks/useBillingEnabled", () => ({
  useBillingEnabled: () => mocks.enabled,
}));
vi.mock("@/features/billing/hooks/useBilling", () => ({
  useBilling: () => mocks.billing,
  useBillingActions: () => ({ pendingAction: null, checkout: mocks.checkout }),
}));
vi.mock("@/features/billing/hooks/useCheckoutReturn", () => ({
  useCheckoutReturn: () => ({ phase: mocks.phase, canceled: mocks.canceled }),
}));
vi.mock("@/features/onboarding/components/StepFrame", () => ({
  Eyebrow: ({ children }: { children: ReactNode }) => children,
  StepFrame: ({
    title,
    lede,
    children,
    actions,
  }: {
    title: ReactNode;
    lede: ReactNode;
    children: ReactNode;
    actions: ReactNode;
  }) => createElement("section", null, title, lede, children, actions),
  StepActions: (props: ComponentProps<typeof StepActions>) => {
    mocks.actions = props;
    return props.primaryLabel;
  },
}));

const GIB = 1024 ** 3;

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

const PLANS: BillingPlanOfferInfo[] = [
  offer({ plan: "business", name: "Business", unitAmount: 1500, storageBytes: 1024 * GIB }),
  offer({
    plan: "free",
    name: "Free",
    selfServe: false,
    minSeats: 0,
    maxSeats: 0,
    memberCap: 5,
    storageBytes: 10 * GIB,
    storagePerSeat: false,
    unitAmount: null,
    available: false,
  }),
  offer({ plan: "team", name: "Team" }),
];

const usage = (fields: Partial<BillingUsageInfo> = {}): BillingUsageInfo => ({
  activeMembers: 1,
  pendingInvitations: 0,
  maxMembers: 5,
  storageUsedBytes: 0,
  storageQuotaBytes: 10 * GIB,
  ...fields,
});

const account = (fields: Partial<BillingAccountInfo> = {}): BillingAccountInfo => ({
  effectivePlan: "free",
  effectiveSeats: null,
  plan: "free",
  status: "none",
  seats: null,
  currentPeriodEnd: null,
  cancelAtPeriodEnd: false,
  compPlan: null,
  compUntil: null,
  hasCustomer: false,
  unitAmount: null,
  extraMembers: null,
  extraStorageGib: null,
  specialUntil: null,
  pendingPlan: null,
  pendingSeats: null,
  pendingExpiresAt: null,
  pendingInvoiceId: null,
  ...fields,
});

const TEAM = account({
  effectivePlan: "team",
  effectiveSeats: 10,
  plan: "team",
  status: "active",
  seats: 10,
});

describe("steps", () => {
  it("drops the plan step only once the deployment says it has no billing", () => {
    expect(stepsFor(true)).toBe(ONBOARDING_STEPS);
    expect(stepsFor(null)).toBe(ONBOARDING_STEPS);
    expect(stepsFor(false).map((step) => step.id)).not.toContain("plan");
  });

  it("puts the plan right before the team, so seats exist before invitations", () => {
    const ids = ONBOARDING_STEPS.map((step) => step.id);
    expect(ids.indexOf("team") - ids.indexOf("plan")).toBe(1);
  });

  it("resumes a flow stored on the plan step at the team step without billing", () => {
    expect(shownStep("plan", stepsFor(false))).toBe("team");
    expect(shownStep("plan", stepsFor(true))).toBe("plan");
    expect(shownStep("sharing", stepsFor(false))).toBe("sharing");
  });
});

describe("team seats", () => {
  it("says nothing without billing or without a member cap", () => {
    expect(teamSeats(null, PLANS, usage())).toBeNull();
    expect(teamSeats(account(), PLANS, usage({ maxMembers: null }))).toBeNull();
  });

  it("counts invitations against Free and points back to the plan step when full", () => {
    const room = teamSeats(account(), PLANS, usage({ activeMembers: 1, pendingInvitations: 1 }));
    expect(room).toEqual({ plan: "Free", paidSeats: false, open: 3, cap: 5, canPickPlan: true });
    expect(teamSeatsNote(room!)).toBe(
      "Free has room for 3 more people. An invitation holds its place until it is accepted.",
    );

    const full = teamSeats(account(), PLANS, usage({ activeMembers: 2, pendingInvitations: 3 }));
    expect(teamSeatsNote(full!)).toBe(
      "Free is full at 5 members. Go back one step to pick a plan with more seats.",
    );
  });

  it("sends an owner who already pays to Billing for more seats", () => {
    const full = teamSeats(TEAM, PLANS, usage({ activeMembers: 10, maxMembers: 10 }));
    expect(full?.canPickPlan).toBe(false);
    expect(teamSeatsNote(full!)).toBe(
      "All 10 seats on Team are taken. Add seats in Billing once setup is done.",
    );
    const room = teamSeats(TEAM, PLANS, usage({ activeMembers: 9, maxMembers: 10 }));
    expect(teamSeatsNote(room!)).toBe(
      "Team has 1 open seat. An invitation holds its place until it is accepted.",
    );
  });

  it("does not offer the plan step while a first payment still waits", () => {
    const waiting = account({ plan: "team", status: "incomplete" });
    expect(teamSeats(waiting, PLANS, usage())?.canPickPlan).toBe(false);
  });
});

describe("launch summary", () => {
  it("names the plan with its seats, or Free with its member cap", () => {
    expect(launchPlanLabel(null, PLANS, null)).toBeNull();
    expect(launchPlanLabel(TEAM, PLANS, usage())).toBe("Team plan with 10 seats");
    expect(launchPlanLabel(account(), PLANS, usage())).toBe("Free plan for up to 5 members");
  });
});

describe("PlanStep", () => {
  const render = (onNext = vi.fn()) =>
    renderToStaticMarkup(
      createElement(PlanStep, { organizationName: "Acme", onNext, onBack: vi.fn() }),
    );

  beforeEach(() => {
    mocks.enabled = true;
    mocks.phase = "idle";
    mocks.canceled = false;
    mocks.actions = null;
    mocks.checkout.mockReset();
    mocks.billing = {
      account: account(),
      plans: PLANS,
      usage: usage(),
      loading: false,
      error: null,
      refresh: vi.fn(),
    };
  });

  it("waits for the deployment's answer and lets the owner decide later", () => {
    mocks.enabled = null;
    const onNext = vi.fn();
    expect(render(onNext)).toContain("Loading plans");
    mocks.actions?.onSkip?.();
    expect(onNext).toHaveBeenCalledOnce();
  });

  it("offers every plan with Free picked, and Free just moves on", () => {
    const onNext = vi.fn();
    const markup = render(onNext);

    expect(markup.indexOf("Free")).toBeLessThan(markup.indexOf("Team"));
    expect(markup.indexOf("Team")).toBeLessThan(markup.indexOf("Business"));
    expect(markup).toContain("Up to 5 members and 10 GB of storage.");
    expect(markup).toContain("5 to 50 seats, 250 GB of storage per seat.");
    expect(mocks.actions?.primaryLabel).toBe("Continue on Free");

    mocks.actions?.onPrimary();
    expect(onNext).toHaveBeenCalledOnce();
    expect(mocks.checkout).not.toHaveBeenCalled();
  });

  it("offers a retry when the plans did not load", () => {
    mocks.billing = { ...mocks.billing, account: null, usage: null, error: "Failed" };
    expect(render()).toContain("could not be loaded");
    expect(mocks.actions?.primaryLabel).toBe("Try again");
  });

  it("shows the plan an organization already holds instead of a second checkout", () => {
    mocks.billing = { ...mocks.billing, account: TEAM, usage: usage({ maxMembers: 10 }) };
    const markup = render();

    expect(markup).toContain("Acme is on");
    expect(markup).toContain("Team");
    expect(markup).toContain("10 seats");
    expect(markup).not.toContain('role="radiogroup"');
    expect(mocks.actions?.primaryLabel).toBe("Continue");
  });

  it("waits on Stripe after the return from Checkout", () => {
    mocks.phase = "waiting";
    expect(render()).toContain("Activating your");
    expect(mocks.actions?.busy).toBe(true);
  });

  it("tells the owner a canceled checkout charged nothing and keeps the choice open", () => {
    mocks.canceled = true;
    const markup = render();
    expect(markup).toContain("Checkout was canceled. Nothing was charged.");
    expect(markup).toContain('role="radiogroup"');
  });
});
