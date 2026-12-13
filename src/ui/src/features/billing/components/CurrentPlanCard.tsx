import type { ReactNode } from "react";
import { ArrowCounterClockwise, ArrowSquareOut, UsersThree, XCircle } from "@phosphor-icons/react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { StorageProgressBar } from "@/features/admin/components/storage/StorageProgressBar";
import { BillingNotice } from "@/features/billing/components/BillingNotice";
import { BillingStatusPill } from "@/features/billing/components/BillingPill";
import { SeatMeter } from "@/features/billing/components/SeatMeter";
import type { BillingAction } from "@/features/billing/store/billingSlice";
import {
  FREE_PLAN_ID,
  type BillingAccountInfo,
  type BillingPlanOfferInfo,
  type BillingUsageInfo,
} from "@/features/billing/types/billing";
import { formatMinorUnits } from "@/shared/utils/currencyFormatting";
import {
  pendingChangeNotice,
  type PendingChangeInfo,
} from "@/features/billing/utils/pendingChange";
import { periodLine } from "@/features/billing/utils/planPeriod";
import { countLabel } from "@/features/billing/utils/seats";
import {
  catalogCurrency,
  compActive,
  extrasNotice,
  findOffer,
  holdsPlan,
  isOverMemberLimit,
  isOverStorageLimit,
  monthlyTotal,
  planName,
} from "@/features/billing/utils/subscription";
import { cn } from "@/shared/utils/cn";
import { formatFileSize } from "@/shared/utils/dateFormatting";

/** A change that waits for payment and what the owner can do about it. */
export interface PendingChangeActions {
  change: PendingChangeInfo | null;
  /** Hosted page of the open invoice; null until the owner's invoice list has it. */
  paymentUrl: string | null;
  onFinishPayment: () => void;
  onKeepCurrentPlan: () => void;
}

interface CurrentPlanCardProps {
  account: BillingAccountInfo;
  plans: BillingPlanOfferInfo[];
  usage: BillingUsageInfo;
  canManage: boolean;
  pendingAction: BillingAction | null;
  pending: PendingChangeActions;
  onChangeSeats: () => void;
  onCancel: () => void;
  onResume: () => void;
}

export function CurrentPlanCard({
  account,
  plans,
  usage,
  canManage,
  pendingAction,
  pending,
  onChangeSeats,
  onCancel,
  onResume,
}: CurrentPlanCardProps) {
  const total = monthlyTotal(account, plans);
  const period = periodLine(account, plans);
  const extras = extrasNotice(account);
  const currency = catalogCurrency(plans);
  const seatCap = usage.maxMembers ?? account.effectiveSeats;
  const paidSeats = account.effectivePlan !== FREE_PLAN_ID;
  const overSeats = isOverMemberLimit(usage.activeMembers, seatCap);
  const manageable = canManage && holdsPlan(account);
  const busy = pendingAction !== null;

  let totalValue: string | null = null;
  let totalDetail: string | null = null;
  if (total) {
    totalValue = formatMinorUnits(total.amount, total.currency);
    totalDetail = `${countLabel(total.seats, "seat")} at ${formatMinorUnits(total.unitAmount, total.currency)}`;
  } else if (compActive(account)) {
    totalValue = "No charge";
  } else if (account.effectivePlan === FREE_PLAN_ID && currency) {
    totalValue = formatMinorUnits(0, currency, { trimWhole: true });
  }

  return (
    <Card tone="surface" className="overflow-hidden" data-testid="billing-current-plan">
      <div className="space-y-5 p-4 md:p-6">
        <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-lg font-semibold text-foreground">
                {planName(account.effectivePlan, plans)}
              </h3>
              <BillingStatusPill account={account} />
            </div>
            {period && <p className="mt-1 text-sm text-muted-foreground">{period}</p>}
            {extras && (
              <p className="mt-1 text-sm text-muted-foreground" data-testid="billing-extras">
                {extras}
              </p>
            )}
          </div>
          {totalValue && (
            <div className="sm:text-right">
              <p className="text-xs text-muted-foreground">Monthly total</p>
              <p className="text-xl font-semibold tabular-nums text-foreground">{totalValue}</p>
              {totalDetail && (
                <p className="text-xs tabular-nums text-muted-foreground">{totalDetail}</p>
              )}
            </div>
          )}
        </div>

        {pending.change && (
          <BillingNotice
            tone="warning"
            testId="billing-pending-change"
            action={
              canManage ? (
                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    variant="default"
                    size="md"
                    onClick={pending.onFinishPayment}
                    disabled={!pending.paymentUrl || busy}
                    data-testid="billing-finish-payment"
                  >
                    <ArrowSquareOut size={16} weight="bold" />
                    Finish payment
                  </Button>
                  <Button
                    variant="ghost"
                    size="md"
                    onClick={pending.onKeepCurrentPlan}
                    loading={pendingAction === "discard"}
                    disabled={busy}
                    data-testid="billing-keep-plan"
                  >
                    Keep current plan
                  </Button>
                </div>
              ) : undefined
            }
          >
            {pendingChangeNotice(account, plans, pending.change)}
            {!canManage && " The organization owner can finish the payment."}
          </BillingNotice>
        )}

        <div className="grid grid-cols-1 gap-5 md:grid-cols-2 md:gap-6">
          <UsageBlock
            label={paidSeats ? "Seats" : "Members"}
            value={
              seatCap === null
                ? countLabel(usage.activeMembers, "member")
                : `${usage.activeMembers} of ${countLabel(seatCap, paidSeats ? "seat" : "member")} in use`
            }
            detail={
              usage.pendingInvitations > 0
                ? `${countLabel(usage.pendingInvitations, "pending invitation")} also ${usage.pendingInvitations === 1 ? "counts" : "count"} when inviting.`
                : null
            }
            over={overSeats}
          >
            {seatCap !== null && <SeatMeter used={usage.activeMembers} cap={seatCap} />}
          </UsageBlock>
          <UsageBlock
            label="Storage"
            value={
              usage.storageQuotaBytes === null
                ? `${formatFileSize(usage.storageUsedBytes)} used`
                : `${formatFileSize(usage.storageUsedBytes)} of ${formatFileSize(usage.storageQuotaBytes)}`
            }
            detail={
              paidSeats && findOffer(plans, account.effectivePlan)?.storagePerSeat
                ? "Pooled across the organization and grows with seats."
                : null
            }
            over={isOverStorageLimit(usage.storageUsedBytes, usage.storageQuotaBytes)}
          >
            {usage.storageQuotaBytes !== null && (
              <StorageProgressBar
                usedBytes={usage.storageUsedBytes}
                quotaBytes={usage.storageQuotaBytes}
                showLabels={false}
              />
            )}
          </UsageBlock>
        </div>
      </div>

      {manageable && (
        <div className="flex flex-wrap items-center gap-2 bg-background/60 px-4 py-3 md:px-6">
          <Button variant="outline" size="md" onClick={onChangeSeats} disabled={busy}>
            <UsersThree size={16} weight="duotone" />
            Change seats
          </Button>
          {account.cancelAtPeriodEnd ? (
            <Button
              variant="default"
              size="md"
              onClick={onResume}
              loading={pendingAction === "resume"}
              disabled={busy}
            >
              <ArrowCounterClockwise size={16} weight="bold" />
              Resume subscription
            </Button>
          ) : (
            <Button
              variant="ghost"
              size="md"
              onClick={onCancel}
              disabled={busy}
              className="text-red-600 hover:text-red-700 dark:text-red-400 dark:hover:text-red-300 sm:ml-auto"
            >
              <XCircle size={16} weight="duotone" />
              Cancel subscription
            </Button>
          )}
        </div>
      )}
    </Card>
  );
}

function UsageBlock({
  label,
  value,
  detail,
  over,
  children,
}: {
  label: string;
  value: string;
  detail: string | null;
  over: boolean;
  /** The meter; absent when the organization has no cap, so an empty track never reads as 0%. */
  children?: ReactNode;
}) {
  return (
    <div>
      <div className="mb-2 flex items-baseline justify-between gap-3">
        <p className="text-xs text-muted-foreground">{label}</p>
        <p
          className={cn(
            "text-sm font-medium tabular-nums text-foreground",
            over && "text-red-600 dark:text-red-400",
          )}
        >
          {value}
        </p>
      </div>
      {children}
      {detail && <p className="mt-2 text-xs text-muted-foreground">{detail}</p>}
    </div>
  );
}
