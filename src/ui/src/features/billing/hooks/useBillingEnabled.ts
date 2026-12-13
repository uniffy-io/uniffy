import { useEffect } from "react";
import { useAppDispatch, useAppSelector } from "@/app/hooks";
import { fetchBillingEnabled } from "@/features/billing/store/billingThunks";
import { selectBillingEnabled } from "@/features/billing/store/billingSlice";

/**
 * Null until the deployment answered; false hides every billing surface. A failed probe stays
 * null and runs again once its backoff elapses, so a network blip never reads as disabled.
 */
export function useBillingEnabled(): boolean | null {
  const dispatch = useAppDispatch();
  const enabled = useAppSelector(selectBillingEnabled);
  const status = useAppSelector((state) => state.billing.enabledStatus);
  const retryAt = useAppSelector((state) => state.billing.enabledRetryAt);

  useEffect(() => {
    if (status === "idle") {
      void dispatch(fetchBillingEnabled());
      return;
    }
    if (status !== "failed" || retryAt === null) return;
    const timer = window.setTimeout(
      () => void dispatch(fetchBillingEnabled()),
      Math.max(0, retryAt - Date.now()),
    );
    return () => window.clearTimeout(timer);
  }, [dispatch, retryAt, status]);

  return enabled;
}
