import { useCallback, useEffect } from "react";
import { useAppDispatch, useAppSelector } from "@/app/hooks";
import { useAdminAccess } from "@/features/admin/hooks/useAdminHooks";
import { useBillingEnabled } from "@/features/billing/hooks/useBillingEnabled";
import {
  cancelSubscription,
  createPortalSession,
  fetchBilling,
  fetchInvoices,
  resumeSubscription,
  startCheckout,
  updateSubscription,
} from "@/features/billing/store/billingThunks";
import { redirectAbandoned, selectBillingOverview } from "@/features/billing/store/billingSlice";
import type {
  CheckoutRequest,
  SubscriptionChange,
  SubscriptionUpdateResult,
} from "@/features/billing/types/billing";

/**
 * Billing reads follow the admin surface's org OWNER or ADMIN gate; mutations need OWNER. The
 * server enforces both.
 */
export function useBillingRole() {
  const { isOrgAdmin } = useAdminAccess();
  const role = useAppSelector((state) => state.auth.currentOrganizationRole);
  return { canRead: isOrgAdmin, isOwner: role === "OWNER" };
}

/**
 * The current organization's plan, usage and price list. Loads once per organization for an org
 * OWNER or ADMIN on a deployment with billing; anyone else gets null data and no request.
 */
export function useBilling() {
  const dispatch = useAppDispatch();
  const enabled = useBillingEnabled();
  const { canRead } = useBillingRole();
  const overview = useAppSelector(selectBillingOverview);
  const loading = useAppSelector((state) => state.billing.loading);
  const error = useAppSelector((state) => state.billing.error);
  const active = enabled === true && canRead;

  useEffect(() => {
    if (active && !overview && !loading && !error) void dispatch(fetchBilling());
  }, [active, dispatch, error, loading, overview]);

  const refresh = useCallback(() => dispatch(fetchBilling()), [dispatch]);
  const refreshQuietly = useCallback(
    () => dispatch(fetchBilling({ background: true })),
    [dispatch],
  );

  return {
    enabled,
    canRead,
    overview: active ? overview : null,
    account: active ? (overview?.account ?? null) : null,
    plans: active ? (overview?.plans ?? []) : [],
    usage: active ? (overview?.usage ?? null) : null,
    canManage: active && (overview?.canManage ?? false),
    loading,
    error,
    refresh,
    refreshQuietly,
  };
}

/** Who may see the summary outside the billing page; the server refuses anyone else. */
export type BillingSummaryAudience = "owner" | "admins";

/**
 * The plan and usage for surfaces outside the billing page, such as the app banner and the members
 * page. Loads in the background and never toasts; a failed load waits out its backoff instead of
 * running again on the next page. Roles outside the audience get null and send no request.
 */
export function useBillingSummary(audience: BillingSummaryAudience) {
  const dispatch = useAppDispatch();
  const enabled = useBillingEnabled();
  const { canRead, isOwner } = useBillingRole();
  const organizationId = useAppSelector((state) => state.auth.currentOrganizationId);
  const overview = useAppSelector(selectBillingOverview);
  const settled = useAppSelector(
    (state) => !state.billing.loading && state.billing.overviewRequestId === null,
  );
  const retryAt = useAppSelector((state) => state.billing.backgroundRetryAt);
  const active = enabled === true && (audience === "owner" ? isOwner : canRead);

  useEffect(() => {
    if (!active || !organizationId || overview || !settled) return;
    // The thunk checks the backoff and anything in flight again, so mounts that race ask once.
    const load = () => void dispatch(fetchBilling({ background: true, ifMissing: true }));
    const wait = retryAt === null ? 0 : retryAt - Date.now();
    if (wait <= 0) {
      load();
      return;
    }
    const timer = window.setTimeout(load, wait);
    return () => window.clearTimeout(timer);
  }, [active, dispatch, organizationId, overview, retryAt, settled]);

  const refreshQuietly = useCallback(() => {
    if (active) void dispatch(fetchBilling({ background: true }));
  }, [active, dispatch]);

  return {
    enabled,
    isOwner,
    overview: active ? overview : null,
    account: active ? (overview?.account ?? null) : null,
    plans: active ? (overview?.plans ?? []) : [],
    usage: active ? (overview?.usage ?? null) : null,
    refreshQuietly,
  };
}

/** Invoices exist only once Stripe knows the organization as a customer, so `load` gates the call. */
export function useBillingInvoices(load: boolean) {
  const dispatch = useAppDispatch();
  const enabled = useBillingEnabled();
  const { canRead } = useBillingRole();
  const invoices = useAppSelector((state) => state.billing.invoices);
  const loaded = useAppSelector((state) => state.billing.invoicesLoaded);
  const loading = useAppSelector((state) => state.billing.invoicesLoading);
  const error = useAppSelector((state) => state.billing.invoicesError);
  const active = enabled === true && canRead && load;

  useEffect(() => {
    if (active && !loaded && !loading && !error) void dispatch(fetchInvoices());
  }, [active, dispatch, error, loaded, loading]);

  const refresh = useCallback(() => dispatch(fetchInvoices()), [dispatch]);

  return { invoices, loaded, loading, error, refresh };
}

/** Subscription changes; Checkout and the portal leave the app, the rest settle in place. */
export function useBillingActions() {
  const dispatch = useAppDispatch();
  const pendingAction = useAppSelector((state) => state.billing.pendingAction);

  useEffect(() => {
    // The back button can restore this page from memory with the redirect still marked busy.
    const onPageShow = (event: PageTransitionEvent) => {
      if (event.persisted) dispatch(redirectAbandoned());
    };
    window.addEventListener("pageshow", onPageShow);
    return () => window.removeEventListener("pageshow", onPageShow);
  }, [dispatch]);

  const checkout = useCallback(
    async (request: CheckoutRequest) => {
      const outcome = await dispatch(startCheckout(request));
      if (startCheckout.fulfilled.match(outcome)) window.location.assign(outcome.payload);
    },
    [dispatch],
  );

  const openPortal = useCallback(async () => {
    const outcome = await dispatch(createPortalSession());
    if (createPortalSession.fulfilled.match(outcome)) window.location.assign(outcome.payload);
  }, [dispatch]);

  /** Null when refused; the toast already said why. */
  const changeSubscription = useCallback(
    async (change: SubscriptionChange): Promise<SubscriptionUpdateResult | null> => {
      const outcome = await dispatch(updateSubscription(change));
      return updateSubscription.fulfilled.match(outcome) ? outcome.payload : null;
    },
    [dispatch],
  );

  const cancel = useCallback(async () => {
    const outcome = await dispatch(cancelSubscription());
    return cancelSubscription.fulfilled.match(outcome);
  }, [dispatch]);

  const resume = useCallback(async () => {
    const outcome = await dispatch(resumeSubscription());
    return resumeSubscription.fulfilled.match(outcome);
  }, [dispatch]);

  return { pendingAction, checkout, openPortal, changeSubscription, cancel, resume };
}
