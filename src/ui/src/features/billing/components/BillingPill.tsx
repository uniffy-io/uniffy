import { Gift } from "@phosphor-icons/react";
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
import { StatusPill } from "@/components/ui/status-pill";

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
    <StatusPill tone="info">
      <Gift size={11} weight="fill" />
      {until ? `${label} until ${formatDateFull(until)}` : label}
    </StatusPill>
  );
}

export function SubscriptionStatusPill({ status }: { status: BillingStatusId }) {
  return <StatusPill tone={STATUS_TONE[status]}>{STATUS_LABEL[status]}</StatusPill>;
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
  return <StatusPill tone={INVOICE_TONE[status]}>{INVOICE_LABEL[status]}</StatusPill>;
}
