import { ClockCounterClockwise, Sparkle, Tag } from "@phosphor-icons/react";
import { timestampDate } from "@bufbuild/protobuf/wkt";
import type { PlatformBillingAccount } from "@uniffy/proto/superadmin/v1/platform_billing_pb";
import { BillingPill } from "@/features/billing/components/BillingPill";
import type { BillingPlanOfferInfo } from "@/features/billing/types/billing";
import { planName } from "@/features/billing/utils/subscription";
import {
  customPricesOf,
  hasExtras,
  moveTargetAmount,
  specialTermsSummary,
} from "@/features/platform/utils/accountTerms";
import { formatMinorUnits } from "@/shared/utils/currencyFormatting";
import { formatDateFull } from "@/shared/utils/dateFormatting";

interface PillProps {
  account: PlatformBillingAccount;
  plans: BillingPlanOfferInfo[];
  currency: string;
}

export function CustomPricePill({ account, plans, currency }: PillProps) {
  const prices = customPricesOf(account);
  if (prices.length === 0) return null;
  const detail = prices
    .map(
      (price) =>
        `${planName(price.plan, plans)} ${formatMinorUnits(price.unitAmount, currency, { trimWhole: true })} per seat`,
    )
    .join(". ");
  return (
    <span title={`${detail}.`}>
      <BillingPill tone="info">
        <Tag size={11} weight="fill" />
        Custom price
      </BillingPill>
    </span>
  );
}

/** Extras when the terms add members or storage, else the seat range they set. */
export function SpecialTermsPill({ account }: { account: PlatformBillingAccount }) {
  const special = account.specialTerms;
  if (!special) return null;
  const label = hasExtras(special) ? "Extras" : "Seat range";
  const until = special.until
    ? ` until ${formatDateFull(timestampDate(special.until).toISOString())}`
    : "";
  const reason = special.reason ? ` Reason: ${special.reason}` : "";
  return (
    <span title={`${specialTermsSummary(special)}.${reason}`}>
      <BillingPill tone="info">
        <Sparkle size={11} weight="fill" />
        {label}
        {until}
      </BillingPill>
    </span>
  );
}

/** The live subscription pays another price than its organization's price. */
export function OldPricePill({ account, plans, currency }: PillProps) {
  if (!account.priceBehind) return null;
  const money = (amount: number) => formatMinorUnits(amount, currency, { trimWhole: true });
  const target = moveTargetAmount(account, plans);
  const paid = account.unitAmount !== undefined ? Number(account.unitAmount) : null;
  const detail = [
    paid !== null ? `Pays ${money(paid)} per seat.` : null,
    target !== null ? `Its price is now ${money(target)}.` : null,
  ]
    .filter(Boolean)
    .join(" ");
  return (
    <span title={detail || "Pays an older price."}>
      <BillingPill tone="warning">
        <ClockCounterClockwise size={11} weight="bold" />
        Old price
      </BillingPill>
    </span>
  );
}
