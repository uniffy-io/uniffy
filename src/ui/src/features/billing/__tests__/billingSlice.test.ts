import { afterEach, describe, expect, it, vi } from "vitest";
import { create } from "@bufbuild/protobuf";
import { timestampFromDate } from "@bufbuild/protobuf/wkt";
import { BinaryWriter, WireType } from "@bufbuild/protobuf/wire";
import { Code, ConnectError } from "@connectrpc/connect";
import {
  BillingAccountSchema,
  BillingPaymentIssue,
  BillingPlan,
  BillingPlanOfferSchema,
  BillingStatus,
  BillingUsageSchema,
  CheckoutReturn,
} from "@uniffy/proto/billing/v1/billing_pb";
import { combineReducers, configureStore, type UnknownAction } from "@reduxjs/toolkit";
import type { AppDispatch, RootState } from "@/app/store";
import { withSessionScope } from "@/app/sessionScope";
import { expectOrganizationLoss } from "@/config/api";
import { resetOrganizationScope } from "@/features/auth/store/authActions";
import { logout } from "@/features/auth/store/authSlice";
import { projectsUiReducer } from "@/features/projects/store/projectsUiSlice";
import { billingApi } from "@/features/billing/api/billingApi";
import {
  billingReducer,
  initialBillingState,
  redirectAbandoned,
  selectBillingEnabled,
  type BillingState,
} from "@/features/billing/store/billingSlice";
import {
  cancelSubscription,
  createPortalSession,
  discardPendingChange,
  fetchBilling,
  startCheckout,
  updateSubscription,
} from "@/features/billing/store/billingThunks";
import type { BillingAccountInfo, BillingOverview } from "@/features/billing/types/billing";

vi.mock("@connectrpc/connect-web", () => ({ createConnectTransport: () => ({}) }));
vi.mock("@/config/env", () => ({ env: { apiBaseUrl: "http://test" } }));
vi.mock("@/shared/crypto/storageEncryption", () => ({
  ENCRYPTION_SEED_MISSING_EVENT: "seed-missing",
  ENCRYPTION_WIPING_EVENT: "wiping",
  forgetStorageKey: vi.fn(),
  isStorageEncryptionSupported: () => false,
  registerEncryptedDatabase: vi.fn(),
}));
vi.mock("@/features/auth/api/authApi", () => ({ authApi: { getAuthConfig: vi.fn() } }));
vi.mock("@/features/billing/api/billingApi", () => ({
  billingApi: {
    getBilling: vi.fn(),
    startCheckout: vi.fn(),
    updateSubscription: vi.fn(),
    discardPendingChange: vi.fn(),
    cancelSubscription: vi.fn(),
    createPortalSession: vi.fn(),
  },
}));

afterEach(() => vi.clearAllMocks());

const rootState = (billing: Partial<BillingState> = {}) =>
  ({
    auth: { currentOrganizationId: "org" },
    billing: { ...initialBillingState, ...billing },
  }) as unknown as RootState;

const getState = () => rootState();

function errorInfo(reason: string): Uint8Array {
  return new BinaryWriter()
    .tag(1, WireType.LengthDelimited)
    .string(reason)
    .tag(2, WireType.LengthDelimited)
    .string("uniffy")
    .finish();
}

function refusal(reason: string, message = "refused"): ConnectError {
  const error = new ConnectError(message, Code.FailedPrecondition);
  error.details.push({ type: "google.rpc.ErrorInfo", value: errorInfo(reason) });
  return error;
}

const account = (overrides: Partial<BillingAccountInfo> = {}): BillingAccountInfo => ({
  effectivePlan: "team",
  effectiveSeats: 5,
  plan: "team",
  status: "active",
  seats: 5,
  currentPeriodEnd: "2027-01-11T00:00:00.000Z",
  cancelAtPeriodEnd: false,
  compPlan: null,
  compUntil: null,
  hasCustomer: true,
  unitAmount: 700,
  extraMembers: null,
  extraStorageGib: null,
  specialUntil: null,
  pendingPlan: null,
  pendingSeats: null,
  pendingExpiresAt: null,
  pendingInvoiceId: null,
  ...overrides,
});

const overview = (overrides: Partial<BillingAccountInfo> = {}): BillingOverview => ({
  account: account(overrides),
  plans: [],
  usage: {
    activeMembers: 3,
    pendingInvitations: 0,
    maxMembers: 5,
    storageUsedBytes: 0,
    storageQuotaBytes: null,
  },
  canManage: true,
});

const loaded = (): BillingState => ({ ...initialBillingState, overview: overview() });

/** Thunks a thunk started, leaving out its own lifecycle actions. */
const thunksDispatched = (dispatch: ReturnType<typeof vi.fn>): number =>
  dispatch.mock.calls.filter(([action]) => typeof action === "function").length;

type ThunkFn = (dispatch: unknown, getState: () => RootState, extra: unknown) => Promise<unknown>;

/** Runs a thunk and folds every action it dispatched, pending included, into the billing state. */
async function replay(thunk: unknown, state: BillingState = initialBillingState) {
  const actions: UnknownAction[] = [];
  const dispatch = (action: unknown) => {
    if (typeof action === "object" && action !== null) actions.push(action as UnknownAction);
    return action;
  };
  await (thunk as ThunkFn)(dispatch, () => rootState(state), undefined);
  return actions.reduce(billingReducer, state);
}

/**
 * The probe answer is cached for the life of the tab, so each case loads the thunks fresh with
 * their own cache and their own mocked config call.
 */
async function freshProbe() {
  vi.resetModules();
  const { authApi: freshAuthApi } = await import("@/features/auth/api/authApi");
  const thunks = await import("@/features/billing/store/billingThunks");
  const slice = await import("@/features/billing/store/billingSlice");
  return {
    getAuthConfig: vi.mocked(freshAuthApi.getAuthConfig),
    fetchEnabled: thunks.fetchBillingEnabled,
    resolveEnabled: thunks.resolveBillingEnabled,
    reducer: slice.billingReducer,
  };
}

describe("billing enabled flag", () => {
  afterEach(() => vi.useRealTimers());

  it("stays unknown until the deployment answers", () => {
    expect(selectBillingEnabled(rootState())).toBeNull();
    expect(selectBillingEnabled(rootState({ enabledStatus: "loading" }))).toBeNull();
  });

  it("reads the deployment answer", async () => {
    const probe = await freshProbe();
    probe.getAuthConfig.mockResolvedValueOnce({ billingEnabled: true } as never);
    const outcome = await probe.fetchEnabled()(vi.fn(), getState, undefined);
    const next = probe.reducer(undefined, outcome);
    expect(next.enabledStatus).toBe("ready");
    expect(selectBillingEnabled(rootState(next))).toBe(true);
  });

  it("keeps a failed probe unknown, never disabled, and backs off before the next", async () => {
    vi.useFakeTimers({ now: 10_000 });
    const probe = await freshProbe();
    probe.getAuthConfig.mockRejectedValueOnce(new Error("Failed to fetch"));
    const outcome = await probe.fetchEnabled()(vi.fn(), getState, undefined);
    expect(probe.fetchEnabled.fulfilled.match(outcome)).toBe(true);
    const next = probe.reducer(undefined, outcome);
    expect(next.enabledStatus).toBe("failed");
    expect(selectBillingEnabled(rootState(next))).toBeNull();
    expect(next.enabledRetryAt).toBe(12_000);

    const second = await probe.fetchEnabled()(vi.fn(), () => rootState(next), undefined);
    expect(probe.getAuthConfig).toHaveBeenCalledTimes(2);
    expect(probe.reducer(next, second).enabledRetryAt).toBe(14_000);
  });

  it("forgets the failures once the deployment answers", async () => {
    const probe = await freshProbe();
    probe.getAuthConfig.mockResolvedValueOnce({ billingEnabled: false } as never);
    const failed = { ...initialBillingState, enabledStatus: "failed" as const, enabledFailures: 3 };
    const outcome = await probe.fetchEnabled()(vi.fn(), () => rootState(failed), undefined);
    const next = probe.reducer(failed, outcome);
    expect(next).toMatchObject({
      enabledStatus: "ready",
      enabledFailures: 0,
      enabledRetryAt: null,
    });
    expect(selectBillingEnabled(rootState(next))).toBe(false);
  });

  it("asks the deployment once and answers later readers from memory", async () => {
    const probe = await freshProbe();
    probe.getAuthConfig.mockResolvedValue({ billingEnabled: false } as never);
    await probe.fetchEnabled()(vi.fn(), getState, undefined);
    // A scope reset clears the slice; the next reader must not call the server again.
    const again = await probe.fetchEnabled()(vi.fn(), getState, undefined);
    expect(again.payload).toBe(false);
    expect(probe.getAuthConfig).toHaveBeenCalledTimes(1);
  });

  it("does not ask while an answer is already stored", async () => {
    const probe = await freshProbe();
    await probe.fetchEnabled()(vi.fn(), () => rootState({ enabledStatus: "ready" }), undefined);
    expect(probe.getAuthConfig).not.toHaveBeenCalled();
  });

  it("lets a caller that needs the answer now join the probe in flight", async () => {
    const probe = await freshProbe();
    let answer: (config: { billingEnabled: boolean }) => void = () => {};
    probe.getAuthConfig.mockReturnValue(new Promise((resolve) => (answer = resolve)) as never);
    const store = configureStore({
      reducer: { auth: () => ({ currentOrganizationId: "org" }), billing: probe.reducer },
    });
    const dispatch = store.dispatch as AppDispatch;
    void dispatch(probe.fetchEnabled());
    const joined = dispatch(probe.resolveEnabled());
    answer({ billingEnabled: true });
    expect((await joined).payload).toBe(true);
    expect(probe.getAuthConfig).toHaveBeenCalledTimes(1);
  });
});

describe("billing overview", () => {
  it("converts the proto response into plain values", async () => {
    vi.mocked(billingApi.getBilling).mockResolvedValueOnce({
      account: create(BillingAccountSchema, {
        effectivePlan: BillingPlan.TEAM,
        effectiveSeats: 4,
        plan: BillingPlan.TEAM,
        status: BillingStatus.PAST_DUE,
        seats: 4,
        currentPeriodEnd: timestampFromDate(new Date("2027-01-11T00:00:00Z")),
        hasCustomer: true,
      }),
      plans: [
        create(BillingPlanOfferSchema, {
          plan: BillingPlan.TEAM,
          name: "Team",
          selfServe: true,
          minSeats: 1,
          maxSeats: 50,
          storageBytes: 268_435_456_000n,
          storagePerSeat: true,
          unitAmount: 700n,
          currency: "eur",
          available: true,
        }),
        create(BillingPlanOfferSchema, { plan: BillingPlan.UNSPECIFIED, name: "Unknown" }),
      ],
      usage: create(BillingUsageSchema, {
        activeMembers: 3,
        maxMembers: 4,
        storageUsedBytes: 1024n,
      }),
      canManage: false,
    } as never);
    const next = await replay(fetchBilling());
    expect(billingApi.getBilling).toHaveBeenCalledWith({ organizationId: "org" });
    expect(next.overview?.account).toMatchObject({
      plan: "team",
      status: "past_due",
      seats: 4,
      currentPeriodEnd: "2027-01-11T00:00:00.000Z",
      compPlan: null,
    });
    expect(next.overview?.plans).toHaveLength(1);
    expect(next.overview?.plans[0]).toMatchObject({ unitAmount: 700, storageBytes: 268435456000 });
    expect(next.overview?.usage).toMatchObject({ storageUsedBytes: 1024, storageQuotaBytes: null });
    expect(next.overview?.canManage).toBe(false);
  });

  it("carries the subscribed price, the operator's extras and this organization's own price", async () => {
    vi.mocked(billingApi.getBilling).mockResolvedValueOnce({
      account: create(BillingAccountSchema, {
        effectivePlan: BillingPlan.TEAM,
        plan: BillingPlan.TEAM,
        status: BillingStatus.ACTIVE,
        seats: 5,
        unitAmount: 600n,
        extraMembers: 20,
        extraStorageGib: 500,
        specialUntil: timestampFromDate(new Date("2027-03-01T00:00:00Z")),
      }),
      plans: [
        create(BillingPlanOfferSchema, {
          plan: BillingPlan.TEAM,
          name: "Team",
          minSeats: 3,
          maxSeats: 900,
          unitAmount: 500n,
          currency: "eur",
          customPrice: true,
        }),
      ],
      usage: create(BillingUsageSchema, { activeMembers: 3 }),
      canManage: true,
    } as never);
    const next = await replay(fetchBilling());
    expect(next.overview?.account).toMatchObject({
      unitAmount: 600,
      extraMembers: 20,
      extraStorageGib: 500,
      specialUntil: "2027-03-01T00:00:00.000Z",
    });
    expect(next.overview?.plans[0]).toMatchObject({
      minSeats: 3,
      maxSeats: 900,
      unitAmount: 500,
      customPrice: true,
    });
  });

  it("reads an account without a subscription price or extras as unset", async () => {
    vi.mocked(billingApi.getBilling).mockResolvedValueOnce({
      account: create(BillingAccountSchema, {
        effectivePlan: BillingPlan.FREE,
        plan: BillingPlan.FREE,
        status: BillingStatus.NONE,
      }),
      plans: [create(BillingPlanOfferSchema, { plan: BillingPlan.FREE, name: "Free" })],
      usage: create(BillingUsageSchema, {}),
      canManage: true,
    } as never);
    const next = await replay(fetchBilling());
    expect(next.overview?.account).toMatchObject({
      unitAmount: null,
      extraMembers: null,
      extraStorageGib: null,
      specialUntil: null,
    });
    expect(next.overview?.plans[0].customPrice).toBe(false);
  });

  it("shows a foreground failure and clears it on the next load", async () => {
    vi.mocked(billingApi.getBilling).mockRejectedValueOnce(refusal("billing_provider_unavailable"));
    const failed = await replay(fetchBilling());
    expect(failed.error).toBe("billing_provider_unavailable");
    expect(failed.loading).toBe(false);
    expect(failed.backgroundFailures).toBe(0);
    const retrying = billingReducer(failed, {
      type: fetchBilling.pending.type,
      meta: { requestId: "retry", arg: undefined },
    });
    expect(retrying.loading).toBe(true);
    expect(retrying.error).toBeNull();
  });

  it("keeps the page as it is while polling", async () => {
    const state = loaded();
    vi.mocked(billingApi.getBilling).mockRejectedValueOnce(new Error("Failed to fetch"));
    const failed = await replay(fetchBilling({ background: true }), state);
    expect(failed.loading).toBe(false);
    expect(failed.error).toBeNull();
    expect(failed.overview).toEqual(state.overview);
  });

  it("rejects a quiet poll with an empty value so no toast fires", async () => {
    vi.mocked(billingApi.getBilling).mockRejectedValueOnce(new Error("Failed to fetch"));
    const outcome = await fetchBilling({ background: true })(vi.fn(), getState, undefined);
    expect(outcome.payload).toBe("");
  });
});

describe("overview ordering", () => {
  afterEach(() => vi.useRealTimers());

  const pending = (requestId: string, background = false) => ({
    type: fetchBilling.pending.type,
    meta: { requestId, arg: background ? { background } : undefined },
  });
  const answered = (requestId: string, seats: number, background = false) => ({
    type: fetchBilling.fulfilled.type,
    payload: overview({ seats }),
    meta: { requestId, arg: background ? { background } : undefined },
  });
  const apply = (state: BillingState, ...actions: { type: string }[]) =>
    actions.reduce(billingReducer, state);

  it("keeps the newest answer when an older load answers last", () => {
    const next = apply(
      initialBillingState,
      pending("older"),
      pending("newer", true),
      answered("newer", 7, true),
      answered("older", 5),
    );
    expect(next.overview?.account.seats).toBe(7);
    expect(next.loading).toBe(false);
  });

  it("drops a load that started before the owner canceled and keeps the refresh it starts", async () => {
    vi.mocked(billingApi.cancelSubscription).mockResolvedValueOnce({
      account: create(BillingAccountSchema, {
        plan: BillingPlan.TEAM,
        status: BillingStatus.ACTIVE,
        seats: 5,
        cancelAtPeriodEnd: true,
      }),
    } as never);
    const dispatch = vi.fn();
    const canceled = await cancelSubscription()(dispatch, getState, undefined);
    expect(dispatch).toHaveBeenCalledWith(expect.any(Function));
    const next = apply(
      loaded(),
      pending("poll", true),
      pending("refresh", true),
      canceled,
      answered("poll", 3, true),
    );
    expect(next.overview?.account.cancelAtPeriodEnd).toBe(true);
    expect(next.overviewRequestId).toBe("refresh");
    const refreshed = apply(next, answered("refresh", 6, true));
    expect(refreshed.overview?.account.seats).toBe(6);
  });

  it("keeps the refresh a seat change starts for itself", () => {
    const changed = {
      type: updateSubscription.fulfilled.type,
      payload: { account: account({ seats: 9 }), payment: null },
      meta: { requestId: "change" },
    };
    const next = apply(loaded(), pending("refresh", true), changed, answered("refresh", 10, true));
    expect(next.overviewRequestId).toBeNull();
    expect(next.overview?.account.seats).toBe(10);
  });

  it("backs off an automatic load after a background failure", async () => {
    vi.useFakeTimers({ now: 50_000 });
    vi.mocked(billingApi.getBilling).mockRejectedValueOnce(new Error("Failed to fetch"));
    const state = await replay(fetchBilling({ background: true }));
    expect(state).toMatchObject({ backgroundFailures: 1, backgroundRetryAt: 52_000 });

    await fetchBilling({ background: true, ifMissing: true })(
      vi.fn(),
      () => rootState(state),
      undefined,
    );
    expect(billingApi.getBilling).toHaveBeenCalledTimes(1);

    vi.setSystemTime(52_000);
    vi.mocked(billingApi.getBilling).mockRejectedValueOnce(new Error("Failed to fetch"));
    await fetchBilling({ background: true, ifMissing: true })(
      vi.fn(),
      () => rootState(state),
      undefined,
    );
    expect(billingApi.getBilling).toHaveBeenCalledTimes(2);
  });
});

describe("subscription changes", () => {
  it("rejects with the typed reason the server attached", async () => {
    vi.mocked(billingApi.startCheckout).mockRejectedValueOnce(
      refusal("billing_subscription_exists"),
    );
    const outcome = await startCheckout({ plan: "team", seats: 3 })(vi.fn(), getState, undefined);
    expect(outcome.payload).toBe("billing_subscription_exists");
    expect(billingApi.startCheckout).toHaveBeenCalledWith({
      organizationId: "org",
      plan: BillingPlan.TEAM,
      seats: 3,
      returnTo: CheckoutReturn.BILLING,
    });
  });

  it("asks Stripe to send an onboarding checkout back to the entry flow", async () => {
    vi.mocked(billingApi.startCheckout).mockResolvedValueOnce({
      checkoutUrl: "https://checkout.stripe.com/c/pay/cs_test",
    } as never);
    const outcome = await startCheckout({ plan: "business", seats: 7, returnTo: "onboarding" })(
      vi.fn(),
      getState,
      undefined,
    );
    expect(outcome.payload).toBe("https://checkout.stripe.com/c/pay/cs_test");
    expect(billingApi.startCheckout).toHaveBeenCalledWith({
      organizationId: "org",
      plan: BillingPlan.BUSINESS,
      seats: 7,
      returnTo: CheckoutReturn.ONBOARDING,
    });
  });

  it("keeps the server message for a reason billing does not word", async () => {
    vi.mocked(billingApi.startCheckout).mockRejectedValueOnce(refusal("something_else", "Not now"));
    const outcome = await startCheckout({ plan: "team", seats: 3 })(vi.fn(), getState, undefined);
    expect(outcome.payload).toBe("[failed_precondition] Not now");
  });

  it("marks the redirect busy until the browser leaves", async () => {
    vi.mocked(billingApi.createPortalSession).mockResolvedValueOnce({
      url: "https://billing.stripe.com/p/session",
    } as never);
    const pending = billingReducer(loaded(), {
      type: createPortalSession.pending.type,
    });
    expect(pending.pendingAction).toBe("portal");
    const outcome = await createPortalSession()(vi.fn(), getState, undefined);
    const fulfilled = billingReducer(pending, outcome);
    expect(fulfilled.pendingAction).toBe("portal");
    expect(billingReducer(fulfilled, redirectAbandoned()).pendingAction).toBeNull();
  });

  it("frees the actions when a redirect fails", () => {
    const pending = billingReducer(loaded(), { type: startCheckout.pending.type });
    expect(pending.pendingAction).toBe("checkout");
    const failed = billingReducer(pending, {
      type: startCheckout.rejected.type,
      payload: "billing_price_unavailable",
      meta: { aborted: false },
    });
    expect(failed.pendingAction).toBeNull();
  });

  it("stores the account a change returns and refreshes the usage quietly", async () => {
    vi.mocked(billingApi.updateSubscription).mockResolvedValueOnce({
      account: create(BillingAccountSchema, {
        effectivePlan: BillingPlan.BUSINESS,
        plan: BillingPlan.BUSINESS,
        status: BillingStatus.ACTIVE,
        seats: 8,
        unitAmount: 1_500n,
      }),
    } as never);
    const dispatch = vi.fn();
    const outcome = await updateSubscription({ plan: "business", seats: 8 })(
      dispatch,
      getState,
      undefined,
    );
    expect(dispatch).toHaveBeenCalled();
    const next = billingReducer(
      billingReducer(loaded(), { type: updateSubscription.pending.type }),
      outcome,
    );
    expect(next.pendingAction).toBeNull();
    // A plan switch moves the subscription to the new plan's price, so the total follows it.
    expect(next.overview?.account).toMatchObject({ plan: "business", seats: 8, unitAmount: 1500 });
  });

  it("keeps a change that waits for payment beside the account and reloads the invoices", async () => {
    const expiresAt = new Date("2026-12-14T10:00:00Z");
    vi.mocked(billingApi.updateSubscription).mockResolvedValueOnce({
      account: create(BillingAccountSchema, {
        effectivePlan: BillingPlan.TEAM,
        plan: BillingPlan.TEAM,
        status: BillingStatus.ACTIVE,
        seats: 5,
        pendingPlan: BillingPlan.TEAM,
        pendingSeats: 6,
        pendingExpiresAt: timestampFromDate(expiresAt),
        pendingInvoiceId: "in_wait",
      }),
      paymentPending: true,
      paymentIssue: BillingPaymentIssue.AUTHENTICATION_REQUIRED,
      paymentUrl: "https://invoice.stripe.com/i/acct_1/test_1",
    } as never);
    const dispatch = vi.fn();
    const outcome = await updateSubscription({ plan: "team", seats: 6 })(
      dispatch,
      getState,
      undefined,
    );

    expect(outcome.payload).toMatchObject({
      payment: {
        issue: "authentication_required",
        url: "https://invoice.stripe.com/i/acct_1/test_1",
      },
    });
    // One quiet overview reload and one invoice reload for the open invoice.
    expect(thunksDispatched(dispatch)).toBe(2);
    const next = billingReducer(loaded(), outcome);
    expect(next.overview?.account).toMatchObject({
      seats: 5,
      pendingPlan: "team",
      pendingSeats: 6,
      pendingExpiresAt: expiresAt.toISOString(),
      pendingInvoiceId: "in_wait",
    });
  });

  it("reads an applied change as holding no payment", async () => {
    vi.mocked(billingApi.updateSubscription).mockResolvedValueOnce({
      account: create(BillingAccountSchema, { plan: BillingPlan.TEAM, seats: 6 }),
      paymentPending: false,
    } as never);
    const dispatch = vi.fn();
    const outcome = await updateSubscription({ plan: "team", seats: 6 })(
      dispatch,
      getState,
      undefined,
    );

    expect(outcome.payload).toMatchObject({ payment: null });
    expect(thunksDispatched(dispatch)).toBe(1);
  });

  it("marks keeping the current plan busy and stores the account it returns", async () => {
    vi.mocked(billingApi.discardPendingChange).mockResolvedValueOnce({
      discarded: true,
      account: create(BillingAccountSchema, { plan: BillingPlan.TEAM, seats: 5 }),
    } as never);
    const busy = billingReducer(loaded(), { type: discardPendingChange.pending.type });
    expect(busy.pendingAction).toBe("discard");

    const outcome = await discardPendingChange()(vi.fn(), getState, undefined);
    const next = billingReducer(busy, outcome);

    expect(outcome.payload).toMatchObject({ discarded: true });
    expect(next.pendingAction).toBeNull();
    expect(next.overview?.account).toMatchObject({ seats: 5, pendingSeats: null });
  });

  it("records a cancel at period end", async () => {
    vi.mocked(billingApi.cancelSubscription).mockResolvedValueOnce({
      account: create(BillingAccountSchema, {
        effectivePlan: BillingPlan.TEAM,
        plan: BillingPlan.TEAM,
        status: BillingStatus.ACTIVE,
        seats: 5,
        cancelAtPeriodEnd: true,
      }),
    } as never);
    const outcome = await cancelSubscription()(vi.fn(), getState, undefined);
    const next = billingReducer(loaded(), outcome);
    expect(next.overview?.account.cancelAtPeriodEnd).toBe(true);
  });
});

describe("session scope", () => {
  const reducer = withSessionScope(
    combineReducers({ projectsUi: projectsUiReducer, billing: billingReducer }),
  );
  const withBilling = () => {
    const start = reducer(undefined, { type: "@@init" });
    return { ...start, billing: { ...loaded(), enabled: true, enabledStatus: "ready" as const } };
  };

  it("drops one organization's billing when the tab switches organization", () => {
    const next = reducer(withBilling(), resetOrganizationScope());
    expect(next.billing).toEqual(initialBillingState);
  });

  it("drops billing on logout", () => {
    const next = reducer(withBilling(), logout());
    expect(next.billing).toEqual(initialBillingState);
  });

  it("asks nothing for an organization this tab is leaving", async () => {
    // The scope reset empties billing before the refresh drops the deleted organization.
    const release = expectOrganizationLoss("org");
    try {
      await replay(fetchBilling({ background: true, ifMissing: true }));
      await replay(fetchBilling());
    } finally {
      release();
    }
    expect(billingApi.getBilling).not.toHaveBeenCalled();

    vi.mocked(billingApi.getBilling).mockRejectedValueOnce(refusal("billing_disabled"));
    await replay(fetchBilling({ background: true, ifMissing: true }));
    expect(billingApi.getBilling).toHaveBeenCalledWith({ organizationId: "org" });
  });
});
