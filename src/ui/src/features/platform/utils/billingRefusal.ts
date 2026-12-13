import { toast } from "sonner";
import { friendlyErrorMessage } from "@/config";
import { billingRejection } from "@/features/billing/utils/billingErrors";

/** Platform billing calls run outside Redux, so their refusals take the global wording here. */
export function toastBillingRefusal(error: unknown, fallback: string): void {
  const message = friendlyErrorMessage(billingRejection(error, fallback));
  if (message) toast.error(message);
}
