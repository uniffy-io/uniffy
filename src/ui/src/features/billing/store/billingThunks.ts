import { createAsyncThunk } from "@reduxjs/toolkit";
import type { AppDispatch, RootState } from "@/app/store";
import { isOrganizationLossExpected } from "@/config/api";
import { friendlyErrorMessage } from "@/config/errorMessages";
import { authApi } from "@/features/auth/api/authApi";
import { billingApi } from "@/features/billing/api/billingApi";
import {
  accountFromProto,
  CHECKOUT_RETURN_TO_PROTO,
  invoiceFromProto,
  overviewFromProto,
  PLAN_TO_PROTO,
  previewFromProto,
  subscriptionUpdateFromProto,
} from "@/features/billing/store/billingConverters";
import type {
  BillingAccountInfo,
  BillingInvoiceInfo,
  BillingOverview,
  CheckoutRequest,
  SubscriptionChange,
  SubscriptionPreviewInfo,
  SubscriptionUpdateResult,
} from "@/features/billing/types/billing";
import { billingRejection } from "@/features/billing/utils/billingErrors";
import { automaticLoadDue, retryDelayMs } from "@/features/billing/utils/retry";

type ThunkConfig = { state: RootState; rejectValue: string; dispatch: AppDispatch };

/** When the next attempt may run after a failure; null after a success. */
type RetryMeta = { retryAt: number | null };

const INVOICE_PAGE_SIZE = 24;

function organizationIdOf(state: RootState): string {
  const organizationId = state.auth.currentOrganizationId;
  if (!organizationId) throw new Error("No organization is selected");
  return organizationId;
}

/**
 * The deployment answers the billing question the same way for every organization and user, so a
 * tab asks once; a scope reset clears the slice and the next read resolves from this promise.
 */
let deploymentBillingEnabled: Promise<boolean> | null = null;

function readDeploymentBillingEnabled(): Promise<boolean> {
  if (!deploymentBillingEnabled) {
    deploymentBillingEnabled = authApi
      .getAuthConfig()
      .then((config) => config.billingEnabled)
      .catch((error: unknown) => {
        deploymentBillingEnabled = null;
        throw error;
      });
  }
  return deploymentBillingEnabled;
}

/**
 * A failed probe settles as null rather than rejecting: it is background state, not an action to
 * toast. The answer stays unknown and the meta says when the next probe may run.
 */
export const fetchBillingEnabled = createAsyncThunk<
  boolean | null,
  void,
  ThunkConfig & { fulfilledMeta: RetryMeta }
>(
  "billing/fetchEnabled",
  async (_, { getState, fulfillWithValue }) => {
    try {
      return fulfillWithValue(await readDeploymentBillingEnabled(), { retryAt: null });
    } catch {
      const failures = getState().billing.enabledFailures + 1;
      return fulfillWithValue(null, { retryAt: Date.now() + retryDelayMs(failures) });
    }
  },
  {
    condition: (_, { getState }) => {
      const status = getState().billing.enabledStatus;
      return status === "idle" || status === "failed";
    },
  },
);

/**
 * The deployment answer for a caller that cannot wait for a render: starts the probe when none
 * runs, joins the one in flight otherwise, and settles as null while the deployment is unreachable.
 */
export const resolveBillingEnabled = createAsyncThunk<boolean | null, void, ThunkConfig>(
  "billing/resolveEnabled",
  async (_, { dispatch, getState }) => {
    const { enabled, enabledStatus } = getState().billing;
    if (enabledStatus === "ready") return enabled;
    const probe = await dispatch(fetchBillingEnabled());
    if (fetchBillingEnabled.fulfilled.match(probe)) return probe.payload;
    try {
      return await readDeploymentBillingEnabled();
    } catch {
      return null;
    }
  },
);

export interface FetchBillingArgs {
  /** Polling and refreshes after a change keep the page on screen and stay quiet on failure. */
  background?: boolean;
  /** A surface that only needs the overview loads it while none is stored and none backs off. */
  ifMissing?: boolean;
}

export const fetchBilling = createAsyncThunk<
  BillingOverview,
  FetchBillingArgs | void,
  ThunkConfig & { rejectedMeta: RetryMeta }
>(
  "billing/fetch",
  async (args, { getState, rejectWithValue }) => {
    try {
      const response = await billingApi.getBilling({
        organizationId: organizationIdOf(getState()),
      });
      return overviewFromProto(response);
    } catch (error) {
      // An empty value maps to no toast; the foreground load shows its failure on the page.
      if (args?.background) {
        const failures = getState().billing.backgroundFailures + 1;
        return rejectWithValue("", { retryAt: Date.now() + retryDelayMs(failures) });
      }
      return rejectWithValue(billingRejection(error, "Failed to load billing"), { retryAt: null });
    }
  },
  {
    condition: (args, { getState }) => {
      const state = getState();
      // Leaving resets the billing slice before the refresh drops the organization, so a
      // mounted surface would ask again for one whose grant is already gone.
      if (isOrganizationLossExpected(state.auth.currentOrganizationId)) return false;
      const billing = state.billing;
      if (args?.ifMissing) return automaticLoadDue(billing, Date.now());
      // Several surfaces read billing at once; the first foreground load serves them all.
      return Boolean(args?.background) || !billing.loading;
    },
  },
);

/** Resolves to the hosted Checkout address; the caller leaves the app for it. */
export const startCheckout = createAsyncThunk<string, CheckoutRequest, ThunkConfig>(
  "billing/startCheckout",
  async ({ plan, seats, returnTo = "billing" }, { getState, rejectWithValue }) => {
    try {
      const response = await billingApi.startCheckout({
        organizationId: organizationIdOf(getState()),
        plan: PLAN_TO_PROTO[plan],
        seats,
        returnTo: CHECKOUT_RETURN_TO_PROTO[returnTo],
      });
      if (!response.checkoutUrl) return rejectWithValue("billing_provider_unavailable");
      return response.checkoutUrl;
    } catch (error) {
      return rejectWithValue(billingRejection(error, "Failed to start checkout"));
    }
  },
);

export interface CheckoutConfirmation {
  /** False while Stripe still processes the payment. */
  applied: boolean;
  account: BillingAccountInfo;
}

export const confirmCheckout = createAsyncThunk<CheckoutConfirmation, string, ThunkConfig>(
  "billing/confirmCheckout",
  async (sessionId, { getState, rejectWithValue }) => {
    try {
      const response = await billingApi.confirmCheckout({
        organizationId: organizationIdOf(getState()),
        sessionId,
      });
      return { applied: response.applied, account: accountFromProto(response.account) };
    } catch (error) {
      return rejectWithValue(billingRejection(error, "Failed to confirm the payment"));
    }
  },
);

export type PreviewOutcome =
  | { preview: SubscriptionPreviewInfo; error: null }
  | { preview: null; error: string };

/**
 * Settles with an outcome instead of rejecting: the change dialog shows a failed preview beside
 * the seat picker, and a toast per debounced keystroke would bury it.
 */
export const previewSubscriptionChange = createAsyncThunk<
  PreviewOutcome,
  SubscriptionChange,
  ThunkConfig
>("billing/previewChange", async ({ plan, seats }, { getState }) => {
  try {
    const response = await billingApi.previewSubscriptionChange({
      organizationId: organizationIdOf(getState()),
      plan: PLAN_TO_PROTO[plan],
      seats,
    });
    return { preview: previewFromProto(response), error: null };
  } catch (error) {
    return {
      preview: null,
      error:
        friendlyErrorMessage(billingRejection(error, "")) ?? "The price preview is not available.",
    };
  }
});

export const updateSubscription = createAsyncThunk<
  SubscriptionUpdateResult,
  SubscriptionChange,
  ThunkConfig
>(
  "billing/updateSubscription",
  async ({ plan, seats }, { getState, dispatch, rejectWithValue }) => {
    try {
      const response = await billingApi.updateSubscription({
        organizationId: organizationIdOf(getState()),
        plan: PLAN_TO_PROTO[plan],
        seats,
      });
      // Seats rewrite the member and storage caps the usage block shows.
      void dispatch(fetchBilling({ background: true }));
      const result = subscriptionUpdateFromProto(response);
      // A waiting change cut an open invoice, which "Finish payment" opens from the list.
      if (result.payment) void dispatch(fetchInvoices());
      return result;
    } catch (error) {
      return rejectWithValue(billingRejection(error, "Failed to change the subscription"));
    }
  },
);

/** Keeps the current plan: the invoice of the waiting change is voided, which drops the change. */
export const discardPendingChange = createAsyncThunk<
  { discarded: boolean; account: BillingAccountInfo },
  void,
  ThunkConfig
>("billing/discardPendingChange", async (_, { getState, dispatch, rejectWithValue }) => {
  try {
    const response = await billingApi.discardPendingChange({
      organizationId: organizationIdOf(getState()),
    });
    // A change paid meanwhile applied instead, and either way the invoice changed status.
    void dispatch(fetchBilling({ background: true }));
    void dispatch(fetchInvoices());
    return { discarded: response.discarded, account: accountFromProto(response.account) };
  } catch (error) {
    return rejectWithValue(billingRejection(error, "Failed to keep the current plan"));
  }
});

export const cancelSubscription = createAsyncThunk<BillingAccountInfo, void, ThunkConfig>(
  "billing/cancelSubscription",
  async (_, { getState, dispatch, rejectWithValue }) => {
    try {
      const response = await billingApi.cancelSubscription({
        organizationId: organizationIdOf(getState()),
      });
      // Every change re-applies the caps server side, so the usage block reloads as well.
      void dispatch(fetchBilling({ background: true }));
      return accountFromProto(response.account);
    } catch (error) {
      return rejectWithValue(billingRejection(error, "Failed to cancel the subscription"));
    }
  },
);

export const resumeSubscription = createAsyncThunk<BillingAccountInfo, void, ThunkConfig>(
  "billing/resumeSubscription",
  async (_, { getState, dispatch, rejectWithValue }) => {
    try {
      const response = await billingApi.resumeSubscription({
        organizationId: organizationIdOf(getState()),
      });
      void dispatch(fetchBilling({ background: true }));
      return accountFromProto(response.account);
    } catch (error) {
      return rejectWithValue(billingRejection(error, "Failed to resume the subscription"));
    }
  },
);

/** Resolves to the Stripe customer portal address; the caller leaves the app for it. */
export const createPortalSession = createAsyncThunk<string, void, ThunkConfig>(
  "billing/createPortalSession",
  async (_, { getState, rejectWithValue }) => {
    try {
      const response = await billingApi.createPortalSession({
        organizationId: organizationIdOf(getState()),
      });
      if (!response.url) return rejectWithValue("billing_provider_unavailable");
      return response.url;
    } catch (error) {
      return rejectWithValue(billingRejection(error, "Failed to open billing management"));
    }
  },
);

export const fetchInvoices = createAsyncThunk<BillingInvoiceInfo[], void, ThunkConfig>(
  "billing/fetchInvoices",
  async (_, { getState, rejectWithValue }) => {
    try {
      const response = await billingApi.listInvoices({
        organizationId: organizationIdOf(getState()),
        limit: INVOICE_PAGE_SIZE,
      });
      return response.invoices.map(invoiceFromProto);
    } catch (error) {
      return rejectWithValue(billingRejection(error, "Failed to load invoices"));
    }
  },
  { condition: (_, { getState }) => !getState().billing.invoicesLoading },
);
