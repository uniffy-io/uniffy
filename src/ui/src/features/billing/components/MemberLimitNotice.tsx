import { Button } from "@/components/ui/button";
import { MEMBER_LIMIT_MESSAGE } from "@/config/errorMessages";
import { BillingNotice } from "@/features/billing/components/BillingNotice";
import { useBillingRole } from "@/features/billing/hooks/useBilling";
import { useBillingEnabled } from "@/features/billing/hooks/useBillingEnabled";
import {
  MEMBER_LIMIT_DETAIL,
  MEMBER_LIMIT_TITLE,
  memberLimitGuidance,
} from "@/features/billing/utils/memberLimit";

/** Shown in place of a toast when an invitation hits the member cap. */
export function MemberLimitNotice({ onAddSeats }: { onAddSeats: () => void }) {
  const billingEnabled = useBillingEnabled();
  const { isOwner } = useBillingRole();
  const guidance = memberLimitGuidance(billingEnabled, isOwner);
  const detail = MEMBER_LIMIT_DETAIL[guidance];

  return (
    <BillingNotice
      tone="warning"
      title={detail ? MEMBER_LIMIT_TITLE : undefined}
      action={
        guidance === "add_seats" ? (
          <Button variant="outline" size="md" className="h-11 md:h-8" onClick={onAddSeats}>
            Add seats
          </Button>
        ) : undefined
      }
      testId="member-limit-notice"
    >
      {detail ?? <span className="font-medium text-foreground">{MEMBER_LIMIT_MESSAGE}</span>}
    </BillingNotice>
  );
}
