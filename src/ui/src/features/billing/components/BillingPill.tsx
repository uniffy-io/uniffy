import type { ReactNode } from "react";
import { Gift } from "@phosphor-icons/react";
import { cn } from "@/shared/utils/cn";
import { formatDateFull } from "@/shared/utils/dateFormatting";
import type {
  BillingAccountInfo,
  BillingInvoiceStatusId,
  BillingStatusId,
} from "@/features/billing/types/billing";
import {
  compActive,
  hasLiveSubscription,
  STATUS_LABEL,
  STATUS_TONE,
  type StatusTone,
} from "@/features/billing/utils/subscription";

const TONE_CLASS: Record<StatusTone, string> = {
  default: "bg-muted text-muted-foreground",
  info: "bg-primary/10 text-primary",
  success: "bg-green-100 text-green-800 dark:bg-green-900/30 dark:text-green-400",
  warning: "bg-yellow-100 text-yellow-800 dark:bg-yellow-900/30 dark:text-yellow-400",
  danger: "bg-red-100 text-red-800 dark:bg-red-900/30 dark:text-red-400",
};

export function BillingPill({
  tone,
  children,
  className,
}: {
  tone: StatusTone;
  children: ReactNode;
  className?: string;
}) {
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1 whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-medium",
        TONE_CLASS[tone],
        className,
      )}
    >
      {children}
    </span>
  );
}

/**
 * A complimentary plan from the platform operator, with its end date when it has one. Operators
 * also see the plan and version it holds, such as "Team v3".
 */
export function ComplimentaryPill({
  until,
  planLabel,
}: {
  until: string | null;
  planLabel?: string | null;
}) {
  const label = planLabel ? `Complimentary ${planLabel}` : "Complimentary";
  return (
    <BillingPill tone="info">
      <Gift size={11} weight="fill" />
      {until ? `${label} until ${formatDateFull(until)}` : label}
    </BillingPill>
  );
}

export function SubscriptionStatusPill({ status }: { status: BillingStatusId }) {
  return <BillingPill tone={STATUS_TONE[status]}>{STATUS_LABEL[status]}</BillingPill>;
}

/**
 * A complimentary plan in force speaks for the account; otherwise the status of a subscription
 * Stripe still holds. One that ended leaves the organization on Free with nothing to report.
 */
export function BillingStatusPill({ account }: { account: BillingAccountInfo }) {
  if (compActive(account)) return <ComplimentaryPill until={account.compUntil} />;
  if (!hasLiveSubscription(account)) return null;
  return <SubscriptionStatusPill status={account.status} />;
}

const INVOICE_LABEL: Record<BillingInvoiceStatusId, string> = {
  draft: "Draft",
  open: "Open",
  paid: "Paid",
  uncollectible: "Uncollectible",
  void: "Void",
  unknown: "Unknown",
};

const INVOICE_TONE: Record<BillingInvoiceStatusId, StatusTone> = {
  draft: "default",
  open: "warning",
  paid: "success",
  uncollectible: "danger",
  void: "default",
  unknown: "default",
};

export function InvoiceStatusPill({ status }: { status: BillingInvoiceStatusId }) {
  return <BillingPill tone={INVOICE_TONE[status]}>{INVOICE_LABEL[status]}</BillingPill>;
}
