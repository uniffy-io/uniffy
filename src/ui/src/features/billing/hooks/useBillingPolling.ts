import { useEffect, useRef } from "react";
import { useAppDispatch } from "@/app/hooks";
import { fetchBilling } from "@/features/billing/store/billingThunks";
import type { BillingAccountInfo } from "@/features/billing/types/billing";

export const BILLING_POLL_MS = 2_000;

/**
 * Reloads billing quietly while `active` and hands each account it reads to `onAccount`. A
 * Checkout return and a change waiting for payment both wait on Stripe's webhook this way.
 */
export function useBillingPolling(
  active: boolean,
  onAccount?: (account: BillingAccountInfo) => void,
): void {
  const dispatch = useAppDispatch();
  const latest = useRef(onAccount);

  useEffect(() => {
    latest.current = onAccount;
  });

  useEffect(() => {
    if (!active) return;
    let running = true;
    const timer = window.setInterval(() => {
      void dispatch(fetchBilling({ background: true })).then((outcome) => {
        if (running && fetchBilling.fulfilled.match(outcome)) {
          latest.current?.(outcome.payload.account);
        }
      });
    }, BILLING_POLL_MS);
    return () => {
      running = false;
      window.clearInterval(timer);
    };
  }, [active, dispatch]);
}
