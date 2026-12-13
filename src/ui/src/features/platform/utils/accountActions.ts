import { timestampDate } from "@bufbuild/protobuf/wkt";
import type { PlatformBillingAccount } from "@uniffy/proto/superadmin/v1/platform_billing_pb";
import type { BillingPlanId, BillingPlanOfferInfo } from "@/features/billing/types/billing";
import { planName } from "@/features/billing/utils/subscription";
import { moveTargetAmount } from "@/features/platform/utils/accountTerms";
import { formatMinorUnits } from "@/shared/utils/currencyFormatting";
import { formatDateFull } from "@/shared/utils/dateFormatting";

/** Row actions that only need the operator's reason before they run. */
export type ReasonAction =
  | { kind: "clear_comp"; account: PlatformBillingAccount }
  | { kind: "clear_special"; account: PlatformBillingAccount }
  | { kind: "clear_custom_price"; account: PlatformBillingAccount; plan: BillingPlanId }
  | { kind: "move_price"; account: PlatformBillingAccount };

export interface ReasonActionCopy {
  title: string;
  description: string;
  confirmLabel: string;
  success: string;
  failure: string;
}

function moveDescription(
  account: PlatformBillingAccount,
  plans: readonly BillingPlanOfferInfo[],
  currency: string,
): string {
  const money = (amount: number) => formatMinorUnits(amount, currency, { trimWhole: true });
  const target = moveTargetAmount(account, plans);
  const renewal = account.currentPeriodEnd
    ? `at the next renewal on ${formatDateFull(timestampDate(account.currentPeriodEnd).toISOString())}`
    : "at the next renewal";
  const paid =
    account.unitAmount !== undefined
      ? `The subscription pays ${money(Number(account.unitAmount))} per seat. `
      : "";
  const moves =
    target !== null
      ? `It moves to ${money(target)} per seat ${renewal}.`
      : `It moves to its organization's price ${renewal}: the custom price when one is set, else the current list price.`;
  return `${paid}${moves} Nothing is charged now. Tell the customer before the renewal.`;
}

export function reasonActionCopy(
  action: ReasonAction,
  plans: readonly BillingPlanOfferInfo[],
  currency: string,
  applyCurrentTerms = false,
): ReasonActionCopy {
  const name = action.account.organizationName;
  switch (action.kind) {
    case "clear_comp":
      return {
        title: `End the complimentary plan for ${name}?`,
        description:
          "Caps fall back to the subscription, or to Free without one. Members and files stay.",
        confirmLabel: "End complimentary plan",
        success: `Complimentary plan ended for ${name}`,
        failure: "Could not end the complimentary plan",
      };
    case "clear_special":
      return {
        title: `End the special terms for ${name}?`,
        description: "The limits and seat range fall back to the plan's. Members and files stay.",
        confirmLabel: "End special terms",
        success: `Special terms ended for ${name}`,
        failure: "Could not end the special terms",
      };
    case "clear_custom_price": {
      const plan = planName(action.plan, plans);
      return {
        title: `Remove the custom ${plan} price for ${name}?`,
        description: `Checkout and plan switches use the list price again. A live ${plan} subscription moves to the list price at the next renewal. Tell the customer before then.`,
        confirmLabel: "Remove custom price",
        success: `Custom ${plan} price removed for ${name}`,
        failure: "Could not remove the custom price",
      };
    }
    case "move_price":
      return {
        title: `Move ${name} to its current price?`,
        description: moveDescription(action.account, plans, currency),
        confirmLabel: "Move to current price",
        success: applyCurrentTerms
          ? `${name} moves to its current price at the next renewal. The current limits apply now`
          : `${name} moves to its current price at the next renewal`,
        failure: "Could not move the subscription",
      };
  }
}
