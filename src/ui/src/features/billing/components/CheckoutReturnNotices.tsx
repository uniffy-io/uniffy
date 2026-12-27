import { Button } from "@/components/ui/button";
import { Notice } from "@/components/ui/notice";
import type { ActivationPhase } from "@/features/billing/utils/checkoutReturn";

interface CheckoutReturnNoticesProps {
  phase: ActivationPhase;
  canceled: boolean;
  onRefresh: () => void;
}

/** What a return from Stripe Checkout tells the owner when the plan is not simply active. */
export function CheckoutReturnNotices({ phase, canceled, onRefresh }: CheckoutReturnNoticesProps) {
  return (
    <>
      {canceled && (
        <Notice tone="neutral" testId="billing-checkout-canceled">
          Checkout was canceled. Nothing was charged.
        </Notice>
      )}

      {phase === "other_organization" && (
        <Notice tone="neutral" testId="billing-checkout-other-organization">
          This payment belongs to another organization. Switch to it to see its plan.
        </Notice>
      )}

      {phase === "timed_out" && (
        <Notice
          tone="neutral"
          title="Payment still processing"
          action={
            <Button variant="outline" size="md" onClick={onRefresh}>
              Refresh
            </Button>
          }
        >
          Stripe has not confirmed the payment yet. Your plan updates here once it does.
        </Notice>
      )}
    </>
  );
}
