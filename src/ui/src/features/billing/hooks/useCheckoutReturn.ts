import { useEffect, useReducer, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { toast } from "sonner";
import { useAppDispatch, useAppSelector } from "@/app/hooks";
import type { AppDispatch } from "@/app/store";
import { useBillingRole } from "@/features/billing/hooks/useBilling";
import { useBillingPolling } from "@/features/billing/hooks/useBillingPolling";
import {
  confirmCheckout,
  fetchBilling,
  fetchInvoices,
} from "@/features/billing/store/billingThunks";
import {
  ACTIVATION_TIMEOUT_MS,
  activationReducer,
  hasCheckoutParams,
  initialActivation,
  isActivating,
  readCheckoutReturn,
  withoutCheckoutParams,
} from "@/features/billing/utils/checkoutReturn";

type Confirmation = ReturnType<ReturnType<typeof confirmCheckout>>;

/**
 * One confirm call per Checkout session: strict mode's repeated effect and a remount share the
 * first call instead of asking the worker to read the same session from Stripe again.
 */
const confirmations = new Map<string, Confirmation>();

function confirmOnce(dispatch: AppDispatch, sessionId: string): Confirmation {
  const existing = confirmations.get(sessionId);
  if (existing) return existing;
  const confirmation = dispatch(confirmCheckout(sessionId));
  confirmations.set(sessionId, confirmation);
  // An aborted call (session or organization reset) never reached Stripe's verdict, so a remount retries.
  void confirmation.then((outcome) => {
    if (
      confirmCheckout.rejected.match(outcome) &&
      outcome.meta.aborted &&
      confirmations.get(sessionId) === confirmation
    ) {
      confirmations.delete(sessionId);
    }
  });
  return confirmation;
}

/**
 * Handles the return from Stripe Checkout: confirms the session, polls until the plan is active
 * or the wait runs out, then drops the return parameters from the address. A return for another
 * organization only drops them.
 */
export function useCheckoutReturn() {
  const dispatch = useAppDispatch();
  const [params, setParams] = useSearchParams();
  const organizationId = useAppSelector((state) => state.auth.currentOrganizationId);
  const { isOwner } = useBillingRole();
  const [checkoutReturn] = useState(() => readCheckoutReturn(params));
  const [phase, send] = useReducer(activationReducer, undefined, () =>
    initialActivation(checkoutReturn, isOwner, organizationId),
  );
  const activating = isActivating(phase);
  const paramsPresent = hasCheckoutParams(params);
  const sessionId = checkoutReturn?.kind === "success" ? checkoutReturn.sessionId : null;

  useEffect(() => {
    if (phase !== "confirming" || !organizationId || !sessionId) return;
    let active = true;
    void confirmOnce(dispatch, sessionId).then((outcome) => {
      if (!active) return;
      send({
        type: "confirmed",
        status: confirmCheckout.fulfilled.match(outcome) ? outcome.payload.account.status : null,
      });
    });
    return () => {
      active = false;
    };
  }, [dispatch, organizationId, phase, sessionId]);

  useBillingPolling(phase === "waiting", (account) =>
    send({ type: "polled", status: account.status }),
  );

  useEffect(() => {
    if (!activating) return;
    const timer = window.setTimeout(() => send({ type: "timed_out" }), ACTIVATION_TIMEOUT_MS);
    return () => window.clearTimeout(timer);
  }, [activating]);

  useEffect(() => {
    if (phase !== "active") return;
    toast.success("Your plan is active.");
    // The first invoice exists once Stripe took the payment.
    void dispatch(fetchBilling({ background: true }));
    void dispatch(fetchInvoices());
  }, [dispatch, phase]);

  useEffect(() => {
    if (activating || !paramsPresent) return;
    setParams((current) => withoutCheckoutParams(current), { replace: true });
  }, [activating, paramsPresent, setParams]);

  return { phase, canceled: checkoutReturn?.kind === "cancel" };
}
