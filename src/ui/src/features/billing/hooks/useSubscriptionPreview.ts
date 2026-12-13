import { useEffect, useState } from "react";
import { useAppDispatch } from "@/app/hooks";
import {
  previewSubscriptionChange,
  type PreviewOutcome,
} from "@/features/billing/store/billingThunks";
import type { BillingPlanId } from "@/features/billing/types/billing";

const PREVIEW_DEBOUNCE_MS = 400;

/**
 * Proration preview for a plan and seat count, asked for once the stepper settles. A newer pick
 * aborts the older request, and an answer for an older pick is never shown.
 */
export function useSubscriptionPreview(plan: BillingPlanId, seats: number, enabled: boolean) {
  const dispatch = useAppDispatch();
  const [result, setResult] = useState<{ key: string; outcome: PreviewOutcome } | null>(null);
  const key = `${plan}:${seats}`;

  useEffect(() => {
    if (!enabled) return;
    let request: ReturnType<ReturnType<typeof previewSubscriptionChange>> | null = null;
    const timer = window.setTimeout(() => {
      request = dispatch(previewSubscriptionChange({ plan, seats }));
      void request.then((action) => {
        if (previewSubscriptionChange.fulfilled.match(action)) {
          setResult({ key, outcome: action.payload });
        }
      });
    }, PREVIEW_DEBOUNCE_MS);
    return () => {
      window.clearTimeout(timer);
      request?.abort();
    };
  }, [dispatch, enabled, key, plan, seats]);

  const outcome = enabled && result?.key === key ? result.outcome : null;
  return {
    preview: outcome?.preview ?? null,
    error: outcome?.error ?? null,
    loading: enabled && outcome === null,
  };
}
