import { useState, type ReactNode } from "react";
import { ArrowRight, CheckCircle, Database, Users } from "@phosphor-icons/react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { BillingPill } from "@/features/billing/components/BillingPill";
import { SeatStepper } from "@/features/billing/components/SeatStepper";
import type { BillingAction } from "@/features/billing/store/billingSlice";
import {
  FREE_PLAN_ID,
  type BillingAccountInfo,
  type BillingPlanId,
  type BillingPlanOfferInfo,
  type BillingUsageInfo,
  type SubscriptionChange,
} from "@/features/billing/types/billing";
import { formatMinorUnits } from "@/shared/utils/currencyFormatting";
import {
  clampSeats,
  countLabel,
  seatBounds,
  seatRangeNote,
  seatRefusal,
} from "@/features/billing/utils/seats";
import {
  catalogCurrency,
  hasLiveSubscription,
  holdsPlan,
  subscribedPriceBehind,
} from "@/features/billing/utils/subscription";
import { cn } from "@/shared/utils/cn";
import { formatFileSize } from "@/shared/utils/dateFormatting";

const PLAN_ORDER: Record<BillingPlanId, number> = { free: 0, team: 1, business: 2 };

interface PlanTilesProps {
  account: BillingAccountInfo;
  plans: BillingPlanOfferInfo[];
  usage: BillingUsageInfo;
  canManage: boolean;
  pendingAction: BillingAction | null;
  onCheckout: (change: SubscriptionChange) => void;
  onSwitch: (plan: BillingPlanId) => void;
}

export function PlanTiles({
  account,
  plans,
  usage,
  canManage,
  pendingAction,
  onCheckout,
  onSwitch,
}: PlanTilesProps) {
  const ordered = [...plans].sort((a, b) => PLAN_ORDER[a.plan] - PLAN_ORDER[b.plan]);
  // Which tile asked for Checkout, so only its button shows progress.
  const [checkoutPlan, setCheckoutPlan] = useState<BillingPlanId | null>(null);
  // Free shows its price in the same money as the plans sold next to it.
  const currency = catalogCurrency(plans) ?? "";

  return (
    <div className="grid grid-cols-1 gap-4 lg:grid-cols-3" data-testid="billing-plans">
      {ordered.map((offer) => (
        <PlanTile
          key={offer.plan}
          offer={offer}
          currency={offer.currency || currency}
          account={account}
          usage={usage}
          canManage={canManage}
          pendingAction={pendingAction}
          checkingOut={pendingAction === "checkout" && checkoutPlan === offer.plan}
          onCheckout={(change) => {
            setCheckoutPlan(change.plan);
            onCheckout(change);
          }}
          onSwitch={onSwitch}
        />
      ))}
    </div>
  );
}

interface PlanTileProps {
  offer: BillingPlanOfferInfo;
  currency: string;
  account: BillingAccountInfo;
  usage: BillingUsageInfo;
  canManage: boolean;
  pendingAction: BillingAction | null;
  checkingOut: boolean;
  onCheckout: (change: SubscriptionChange) => void;
  onSwitch: (plan: BillingPlanId) => void;
}

function PlanTile({
  offer,
  currency,
  account,
  usage,
  canManage,
  pendingAction,
  checkingOut,
  onCheckout,
  onSwitch,
}: PlanTileProps) {
  const current = offer.plan === account.effectivePlan;
  const perSeat = offer.maxSeats > 0;
  const paysOlderPrice = subscribedPriceBehind(account, offer);

  return (
    <Card
      tone="surface"
      className={cn("flex flex-col p-4 md:p-5", current && "bg-primary/5 shadow-edge-primary")}
      data-testid={`billing-plan-${offer.plan}`}
    >
      <div className="flex items-start justify-between gap-2">
        <h3 className="text-base font-semibold text-foreground">{offer.name}</h3>
        {current && (
          <BillingPill tone="info">
            <CheckCircle size={11} weight="fill" />
            Current plan
          </BillingPill>
        )}
      </div>

      <PlanPrice offer={offer} currency={currency} />
      {paysOlderPrice !== null && (
        <p className="mt-1 text-xs text-muted-foreground" data-testid="billing-plan-paid-price">
          Your subscription pays{" "}
          {formatMinorUnits(paysOlderPrice, offer.currency, { trimWhole: true })} per seat.
        </p>
      )}

      <ul className="mt-4 space-y-2 text-sm text-muted-foreground">
        <PlanFeature icon={<Users size={16} weight="duotone" />}>
          {perSeat
            ? `${offer.minSeats} to ${offer.maxSeats} seats`
            : offer.memberCap
              ? `Up to ${countLabel(offer.memberCap, "member")}`
              : "Members by invitation"}
        </PlanFeature>
        <PlanFeature icon={<Database size={16} weight="duotone" />}>
          {offer.storagePerSeat
            ? `${formatFileSize(offer.storageBytes)} storage per seat, pooled`
            : `${formatFileSize(offer.storageBytes)} storage for the organization`}
        </PlanFeature>
      </ul>

      <div className="mt-auto pt-5">
        <PlanAction
          offer={offer}
          current={current}
          account={account}
          usage={usage}
          canManage={canManage}
          pendingAction={pendingAction}
          checkingOut={checkingOut}
          onCheckout={onCheckout}
          onSwitch={onSwitch}
        />
      </div>
    </Card>
  );
}

function PlanPrice({ offer, currency }: { offer: BillingPlanOfferInfo; currency: string }) {
  if (offer.plan === FREE_PLAN_ID) {
    return (
      <div className="mt-3 flex items-baseline gap-1.5">
        <span className="text-2xl font-bold tabular-nums text-foreground">
          {currency ? formatMinorUnits(0, currency, { trimWhole: true }) : "Free"}
        </span>
        <span className="text-xs text-muted-foreground">per month</span>
      </div>
    );
  }
  if (offer.unitAmount === null) {
    return <p className="mt-3 text-sm text-muted-foreground">Price not available yet</p>;
  }
  return (
    <div className="mt-3 flex flex-wrap items-baseline gap-1.5">
      <span className="text-2xl font-bold tabular-nums text-foreground">
        {formatMinorUnits(offer.unitAmount, offer.currency, { trimWhole: true })}
      </span>
      <span className="text-xs text-muted-foreground">per seat per month</span>
      {offer.customPrice && (
        <BillingPill tone="info" className="self-center">
          Your price
        </BillingPill>
      )}
    </div>
  );
}

function PlanFeature({ icon, children }: { icon: ReactNode; children: ReactNode }) {
  return (
    <li className="flex items-center gap-2">
      <span className="shrink-0 text-subtle-foreground">{icon}</span>
      <span>{children}</span>
    </li>
  );
}

function PlanAction({
  offer,
  current,
  account,
  usage,
  canManage,
  pendingAction,
  checkingOut,
  onCheckout,
  onSwitch,
}: {
  offer: BillingPlanOfferInfo;
  current: boolean;
  account: BillingAccountInfo;
  usage: BillingUsageInfo;
  canManage: boolean;
  pendingAction: BillingAction | null;
  checkingOut: boolean;
  onCheckout: (change: SubscriptionChange) => void;
  onSwitch: (plan: BillingPlanId) => void;
}) {
  const live = hasLiveSubscription(account);

  if (offer.plan === FREE_PLAN_ID) {
    // A subscription already set to end needs no step; the plan card gives its date.
    if (!live || current || account.cancelAtPeriodEnd) return null;
    return (
      <p className="text-xs text-muted-foreground" data-testid="billing-free-note">
        {canManage
          ? "Cancel your subscription to return to Free at the end of the billing period."
          : "Only the organization owner can change the plan."}
      </p>
    );
  }
  if (!canManage) return null;
  if (!offer.selfServe || !offer.available) {
    return (
      <Button variant="outline" size="md" className="h-11 w-full md:h-8" disabled>
        Not available
      </Button>
    );
  }
  if (live) {
    if (offer.plan === account.plan) return null;
    return (
      <Button
        variant="outline"
        size="md"
        className="h-11 w-full md:h-8"
        disabled={!holdsPlan(account) || pendingAction !== null}
        onClick={() => onSwitch(offer.plan)}
      >
        Switch to {offer.name}
      </Button>
    );
  }
  return (
    <CheckoutPicker
      offer={offer}
      usage={usage}
      pendingAction={pendingAction}
      checkingOut={checkingOut}
      onCheckout={onCheckout}
    />
  );
}

/** Seat picker for a first subscription; it starts at the fewest seats the server would accept. */
function CheckoutPicker({
  offer,
  usage,
  pendingAction,
  checkingOut,
  onCheckout,
}: {
  offer: BillingPlanOfferInfo;
  usage: BillingUsageInfo;
  pendingAction: BillingAction | null;
  checkingOut: boolean;
  onCheckout: (change: SubscriptionChange) => void;
}) {
  const bounds = seatBounds(offer, usage);
  const [picked, setPicked] = useState<number | null>(null);
  const [entryValid, setEntryValid] = useState(true);
  const seats = clampSeats(picked ?? bounds.min, bounds);
  const stepperId = `billing-seats-${offer.plan}`;

  if (!bounds.selectable) {
    return <p className="text-xs text-muted-foreground">{seatRefusal(bounds.min, offer, usage)}</p>;
  }

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-3">
        <label htmlFor={stepperId} className="text-sm text-muted-foreground">
          Seats
        </label>
        <SeatStepper
          id={stepperId}
          value={seats}
          min={bounds.min}
          max={bounds.max}
          onChange={setPicked}
          onValidityChange={setEntryValid}
          disabled={pendingAction !== null}
        />
      </div>
      {!entryValid ? (
        <p className="text-xs text-red-600 dark:text-red-400" role="alert">
          {seatRangeNote(offer.name, bounds.min, bounds.max)}
        </p>
      ) : (
        offer.unitAmount !== null && (
          <p className="flex items-baseline justify-between gap-3 text-sm">
            <span className="text-muted-foreground">Monthly total</span>
            <span className="font-medium tabular-nums text-foreground">
              {formatMinorUnits(seats * offer.unitAmount, offer.currency)}
            </span>
          </p>
        )
      )}
      <Button
        variant="default"
        size="md"
        className="h-11 w-full md:h-8"
        onClick={() => onCheckout({ plan: offer.plan, seats })}
        loading={checkingOut}
        disabled={pendingAction !== null || !entryValid}
        data-testid={`billing-checkout-${offer.plan}`}
      >
        Continue to payment
        {!checkingOut && <ArrowRight size={14} weight="bold" />}
      </Button>
    </div>
  );
}
