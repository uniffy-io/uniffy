import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { useAppDispatch, useAppSelector } from "@/app/hooks";
import { useBillingPolling } from "@/features/billing/hooks/useBillingPolling";
import {
  discardPendingChange,
  fetchBilling,
  fetchInvoices,
} from "@/features/billing/store/billingThunks";
import type { BillingAccountInfo, BillingPlanOfferInfo } from "@/features/billing/types/billing";
import {
  PAYMENT_WAIT_MS,
  pendingChange,
  pendingChangeApplied,
  pendingInvoiceUrl,
  type PendingChangeInfo,
} from "@/features/billing/utils/pendingChange";
import { planName } from "@/features/billing/utils/subscription";
import { useRefreshOnReturn } from "@/shared/hooks/useRefreshOnReturn";

function appliedMessage(
  change: PendingChangeInfo,
  before: BillingAccountInfo | null,
  plans: readonly BillingPlanOfferInfo[],
): string {
  return before && change.plan !== before.plan
    ? `Switched to ${planName(change.plan, plans)}.`
    : `Seats updated to ${change.seats}.`;
}

/**
 * A change that waits for payment on the billing page: the hosted page that finishes it, keeping
 * the current plan instead, and a quiet reload once the owner opened the payment page, until the
 * change applies, is dropped or expires.
 */
export function usePendingPayment(
  account: BillingAccountInfo | null,
  plans: readonly BillingPlanOfferInfo[],
) {
  const dispatch = useAppDispatch();
  const invoices = useAppSelector((state) => state.billing.invoices);
  const invoicesLoading = useAppSelector((state) => state.billing.invoicesLoading);
  // Moved forward when the change expires, so it stops reading as waiting without a reload.
  const [clock, setClock] = useState(() => Date.now());
  // The invoice the owner went to pay; a later change cuts another one and is not watched.
  const [watched, setWatched] = useState<{ invoiceId: string | null; until: number } | null>(null);
  const change = account ? pendingChange(account, clock) : null;
  const paymentUrl = pendingInvoiceUrl(change, invoices);
  const expiresAt = change?.expiresAt ?? null;
  const invoiceId = change?.invoiceId ?? null;
  const watching = watched !== null && change !== null && watched.invoiceId === invoiceId;

  const refreshQuietly = useCallback(() => {
    void dispatch(fetchBilling({ background: true }));
  }, [dispatch]);

  // The owner pays in another tab; coming back here reads whether the change applied.
  useRefreshOnReturn(refreshQuietly, change !== null);
  useBillingPolling(watching);

  useEffect(() => {
    if (watched === null) return;
    const timer = window.setTimeout(() => setWatched(null), watched.until - Date.now());
    return () => window.clearTimeout(timer);
  }, [watched]);

  useEffect(() => {
    if (expiresAt === null) return;
    const timer = window.setTimeout(
      () => {
        setClock(Date.now());
        refreshQuietly();
      },
      Math.max(0, Date.parse(expiresAt) - Date.now()),
    );
    return () => window.clearTimeout(timer);
  }, [expiresAt, refreshQuietly]);

  // The invoice list may predate the change; it is read again once per waiting invoice.
  const requestedInvoice = useRef<string | null>(null);
  useEffect(() => {
    if (!invoiceId || paymentUrl || invoicesLoading || requestedInvoice.current === invoiceId) {
      return;
    }
    requestedInvoice.current = invoiceId;
    void dispatch(fetchInvoices());
  }, [dispatch, invoiceId, invoicesLoading, paymentUrl]);

  // Says so once a change that waited is gone: applied when the plan and seats match it.
  const previous = useRef<{ change: PendingChangeInfo; account: BillingAccountInfo } | null>(null);
  useEffect(() => {
    const before = previous.current;
    previous.current = change && account ? { change, account } : null;
    if (!before || change || !account) return;
    if (pendingChangeApplied(before.change, account)) {
      toast.success(appliedMessage(before.change, before.account, plans));
    }
    // The invoice was paid or voided.
    void dispatch(fetchInvoices());
  }, [account, change, dispatch, plans]);

  const watchPayment = useCallback(
    () => setWatched({ invoiceId, until: Date.now() + PAYMENT_WAIT_MS }),
    [invoiceId],
  );

  const keepCurrentPlan = useCallback(async () => {
    const outcome = await dispatch(discardPendingChange());
    if (discardPendingChange.fulfilled.match(outcome) && outcome.payload.discarded) {
      toast.success("Kept the current plan. Nothing was charged.");
    }
  }, [dispatch]);

  return {
    change,
    paymentUrl,
    watchPayment,
    keepCurrentPlan,
  };
}
