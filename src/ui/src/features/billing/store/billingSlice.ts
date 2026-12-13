import { createSlice, isAnyOf } from "@reduxjs/toolkit";
import type { RootState } from "@/app/store";
import {
  cancelSubscription,
  confirmCheckout,
  createPortalSession,
  discardPendingChange,
  fetchBilling,
  fetchBillingEnabled,
  fetchInvoices,
  resumeSubscription,
  startCheckout,
  updateSubscription,
} from "@/features/billing/store/billingThunks";
import type {
  BillingAccountInfo,
  BillingInvoiceInfo,
  BillingOverview,
} from "@/features/billing/types/billing";

export type BillingAction = "checkout" | "portal" | "update" | "discard" | "cancel" | "resume";

/** Organization scoped: `withSessionScope` resets it on an organization switch and on logout. */
export interface BillingState {
  /** Whether the deployment sells plans at all; null until GetAuthConfig answers. */
  enabled: boolean | null;
  /** A failed probe leaves the answer unknown and retries; it never reads as disabled. */
  enabledStatus: "idle" | "loading" | "ready" | "failed";
  enabledFailures: number;
  /** Epoch milliseconds when a failed probe may run again. */
  enabledRetryAt: number | null;
  overview: BillingOverview | null;
  /** The newest overview load in flight; an answer from any other request is stale. */
  overviewRequestId: string | null;
  loading: boolean;
  /** The last foreground load failed; cleared when the next one starts. */
  error: string | null;
  backgroundFailures: number;
  /** Epoch milliseconds when an automatic load may follow a failed background one. */
  backgroundRetryAt: number | null;
  invoices: BillingInvoiceInfo[];
  invoicesLoaded: boolean;
  invoicesLoading: boolean;
  invoicesError: string | null;
  /** The subscription call in flight, so its button shows progress and the others wait. */
  pendingAction: BillingAction | null;
}

export const initialBillingState: BillingState = {
  enabled: null,
  enabledStatus: "idle",
  enabledFailures: 0,
  enabledRetryAt: null,
  overview: null,
  overviewRequestId: null,
  loading: false,
  error: null,
  backgroundFailures: 0,
  backgroundRetryAt: null,
  invoices: [],
  invoicesLoaded: false,
  invoicesLoading: false,
  invoicesError: null,
  pendingAction: null,
};

function storeAccount(state: BillingState, account: BillingAccountInfo): void {
  if (state.overview) state.overview.account = account;
}

const billingSlice = createSlice({
  name: "billing",
  initialState: initialBillingState,
  reducers: {
    /** The browser came back from Stripe through its back button with this page still in memory. */
    redirectAbandoned: (state) => {
      if (state.pendingAction === "checkout" || state.pendingAction === "portal") {
        state.pendingAction = null;
      }
    },
  },
  extraReducers: (builder) => {
    builder
      .addCase(fetchBillingEnabled.pending, (state) => {
        state.enabledStatus = "loading";
      })
      .addCase(fetchBillingEnabled.fulfilled, (state, action) => {
        state.enabled = action.payload;
        if (action.payload === null) {
          state.enabledStatus = "failed";
          state.enabledFailures += 1;
          state.enabledRetryAt = action.meta.retryAt;
          return;
        }
        state.enabledStatus = "ready";
        state.enabledFailures = 0;
        state.enabledRetryAt = null;
      })
      .addCase(fetchBillingEnabled.rejected, (state) => {
        // Aborted by a scope reset before it answered; the next reader asks again.
        state.enabledStatus = "idle";
      })
      .addCase(fetchBilling.pending, (state, action) => {
        state.overviewRequestId = action.meta.requestId;
        if (action.meta.arg?.background) return;
        state.loading = true;
        state.error = null;
      })
      .addCase(fetchBilling.fulfilled, (state, action) => {
        if (!action.meta.arg?.background) state.loading = false;
        // A load that answers after a newer one or after a change would put older values back.
        if (action.meta.requestId !== state.overviewRequestId) return;
        state.overviewRequestId = null;
        state.overview = action.payload;
        state.error = null;
        state.backgroundFailures = 0;
        state.backgroundRetryAt = null;
      })
      .addCase(fetchBilling.rejected, (state, action) => {
        if (!action.meta.arg?.background) state.loading = false;
        if (action.meta.requestId !== state.overviewRequestId) return;
        state.overviewRequestId = null;
        if (action.meta.aborted) return;
        if (action.meta.arg?.background) {
          state.backgroundFailures += 1;
          state.backgroundRetryAt = action.meta.retryAt ?? null;
          return;
        }
        state.error = action.payload || "Failed to load billing";
      })
      .addCase(fetchInvoices.pending, (state) => {
        state.invoicesLoading = true;
        state.invoicesError = null;
      })
      .addCase(fetchInvoices.fulfilled, (state, action) => {
        state.invoicesLoading = false;
        state.invoicesLoaded = true;
        state.invoices = action.payload;
      })
      .addCase(fetchInvoices.rejected, (state, action) => {
        state.invoicesLoading = false;
        if (!action.meta.aborted) state.invoicesError = action.payload || "Failed to load invoices";
      })
      .addCase(startCheckout.pending, (state) => {
        state.pendingAction = "checkout";
      })
      .addCase(createPortalSession.pending, (state) => {
        state.pendingAction = "portal";
      })
      .addCase(updateSubscription.pending, (state) => {
        state.pendingAction = "update";
      })
      .addCase(discardPendingChange.pending, (state) => {
        state.pendingAction = "discard";
      })
      .addCase(updateSubscription.fulfilled, (state, action) => {
        state.pendingAction = null;
        storeAccount(state, action.payload.account);
      })
      .addCase(discardPendingChange.fulfilled, (state, action) => {
        state.pendingAction = null;
        storeAccount(state, action.payload.account);
      })
      .addCase(cancelSubscription.pending, (state) => {
        state.pendingAction = "cancel";
      })
      .addCase(resumeSubscription.pending, (state) => {
        state.pendingAction = "resume";
      })
      .addCase(confirmCheckout.fulfilled, (state, action) => {
        storeAccount(state, action.payload.account);
        // A load already in flight predates the confirmed account. Seat changes, cancel and
        // resume start their own refresh before they settle, and that refresh is the newest load.
        state.overviewRequestId = null;
      })
      .addMatcher(
        isAnyOf(cancelSubscription.fulfilled, resumeSubscription.fulfilled),
        (state, action) => {
          state.pendingAction = null;
          storeAccount(state, action.payload);
        },
      )
      // A fulfilled redirect keeps its button busy until the browser leaves for Stripe.
      .addMatcher(
        isAnyOf(
          startCheckout.rejected,
          createPortalSession.rejected,
          updateSubscription.rejected,
          discardPendingChange.rejected,
          cancelSubscription.rejected,
          resumeSubscription.rejected,
        ),
        (state) => {
          state.pendingAction = null;
        },
      );
  },
});

export const billingReducer = billingSlice.reducer;
export const { redirectAbandoned } = billingSlice.actions;

/** Null until the deployment answered; a failed probe stays unknown while it retries. */
export function selectBillingEnabled(state: RootState): boolean | null {
  const { enabled, enabledStatus } = state.billing;
  return enabledStatus === "ready" ? enabled : null;
}

export const selectBillingOverview = (state: RootState): BillingOverview | null =>
  state.billing.overview;
