import { useState, type ReactNode } from "react";
import { Buildings, User, UsersThree, type Icon } from "@phosphor-icons/react";
import { stagger } from "@/components/orbit/stagger";
import { OptionTile } from "@/components/ui/option-tile";
import { Skeleton } from "@/components/ui/skeleton";
import { CheckoutReturnNotices } from "@/features/billing/components/CheckoutReturnNotices";
import { SeatPicker } from "@/features/billing/components/SeatPicker";
import { useBilling, useBillingActions } from "@/features/billing/hooks/useBilling";
import { useBillingEnabled } from "@/features/billing/hooks/useBillingEnabled";
import { useCheckoutReturn } from "@/features/billing/hooks/useCheckoutReturn";
import {
  FREE_PLAN_ID,
  type BillingAccountInfo,
  type BillingPlanId,
  type BillingPlanOfferInfo,
  type BillingUsageInfo,
} from "@/features/billing/types/billing";
import { isActivating } from "@/features/billing/utils/checkoutReturn";
import { clampSeats, countLabel, seatBounds, seatRefusal } from "@/features/billing/utils/seats";
import {
  findOffer,
  hasLiveSubscription,
  orderedOffers,
  planName,
} from "@/features/billing/utils/subscription";
import { Eyebrow, StepActions, StepFrame } from "@/features/onboarding/components/StepFrame";
import { formatMinorUnits } from "@/shared/utils/currencyFormatting";
import { cn } from "@/shared/utils/cn";
import { formatFileSize } from "@/shared/utils/dateFormatting";

interface PlanStepProps {
  organizationName: string;
  onNext: () => void;
  onBack: () => void;
}

const PLAN_ICON: Record<BillingPlanId, Icon> = {
  free: User,
  team: UsersThree,
  business: Buildings,
};

const ACTIONS_INDEX = 8;

/** Only a deployment with billing shows this step; it waits here while that answer is unknown. */
export function PlanStep(props: PlanStepProps) {
  const enabled = useBillingEnabled();
  if (enabled !== true) return <PlansLoading {...props} />;
  return <PlanChooser {...props} />;
}

function PlanFrame({
  title,
  lede,
  actions,
  children,
}: {
  title?: ReactNode;
  lede: ReactNode;
  actions: ReactNode;
  children?: ReactNode;
}) {
  return (
    <StepFrame
      eyebrow={<Eyebrow>Room to grow</Eyebrow>}
      title={
        title ?? (
          <>
            Pick a <span className="text-primary">plan</span>.
          </>
        )
      }
      lede={lede}
      actions={actions}
    >
      {children}
    </StepFrame>
  );
}

function PlansLoading({
  onNext,
  onBack,
  error,
  onRetry,
}: PlanStepProps & {
  error?: boolean;
  onRetry?: () => void;
}) {
  const list = stagger(3);
  return (
    <PlanFrame
      lede={
        error
          ? "The plans could not be loaded. Try again, or decide later in Billing."
          : "Every organization starts on Free. You can change the plan any time in Billing."
      }
      actions={
        <StepActions
          index={ACTIONS_INDEX}
          primaryLabel={error ? "Try again" : "Loading plans"}
          onPrimary={() => onRetry?.()}
          primaryDisabled={!error}
          onBack={onBack}
          onSkip={onNext}
          skipLabel="Decide later"
        />
      }
    >
      {!error && (
        <div className={cn("grid gap-2", list.className)} style={list.style} aria-busy="true">
          {[0, 1, 2].map((index) => (
            <Skeleton key={index} variant="rectangular" className="h-16 w-full rounded-lg" />
          ))}
        </div>
      )}
    </PlanFrame>
  );
}

function PlanChooser({ organizationName, onNext, onBack }: PlanStepProps) {
  const { account, plans, usage, loading, error, refresh } = useBilling();
  const { pendingAction, checkout } = useBillingActions();
  const { phase, canceled } = useCheckoutReturn();
  const [picked, setPicked] = useState<BillingPlanId>(FREE_PLAN_ID);
  const [pickedSeats, setPickedSeats] = useState<number | null>(null);
  const [seatsValid, setSeatsValid] = useState(true);
  const list = stagger(3);

  const notices = (
    <CheckoutReturnNotices phase={phase} canceled={canceled} onRefresh={() => void refresh()} />
  );

  if (isActivating(phase)) {
    return (
      <PlanFrame
        title={
          <>
            Activating your <span className="text-primary">plan</span>.
          </>
        }
        lede="Stripe is confirming your payment. This usually takes a few seconds."
        actions={
          <StepActions
            index={ACTIONS_INDEX}
            primaryLabel="Activating"
            onPrimary={() => undefined}
            busy
            onSkip={onNext}
            skipLabel="Continue while it finishes"
          />
        }
      />
    );
  }

  if (!account || !usage || plans.length === 0) {
    return (
      <PlansLoading
        organizationName={organizationName}
        onNext={onNext}
        onBack={onBack}
        error={Boolean(error) && !loading}
        onRetry={() => void refresh()}
      />
    );
  }

  if (account.effectivePlan !== FREE_PLAN_ID || hasLiveSubscription(account)) {
    return (
      <PlanFrame
        title={<HeldTitle account={account} plans={plans} organizationName={organizationName} />}
        lede={<HeldLede account={account} plans={plans} usage={usage} />}
        actions={
          <StepActions
            index={ACTIONS_INDEX}
            primaryLabel="Continue"
            onPrimary={onNext}
            onBack={onBack}
          />
        }
      >
        {notices}
      </PlanFrame>
    );
  }

  const offers = orderedOffers(plans);
  const offer = findOffer(plans, picked) ?? offers[0];
  const paid = offer.plan !== FREE_PLAN_ID;
  const bounds = seatBounds(offer, usage);
  const seats = clampSeats(pickedSeats ?? bounds.min, bounds);
  const sellable = offer.selfServe && offer.available && bounds.selectable;
  const checkingOut = pendingAction === "checkout";

  const pick = (plan: BillingPlanId) => {
    setPicked(plan);
    setPickedSeats(null);
    setSeatsValid(true);
  };

  return (
    <PlanFrame
      lede={
        <>
          Every organization starts on Free. Paid plans are billed each month per seat, and you can
          change the plan or cancel any time in Billing.
        </>
      }
      actions={
        <StepActions
          index={ACTIONS_INDEX}
          primaryLabel={paid ? "Continue to payment" : `Continue on ${offer.name}`}
          onPrimary={
            paid ? () => void checkout({ plan: offer.plan, seats, returnTo: "onboarding" }) : onNext
          }
          primaryDisabled={paid && (!sellable || !seatsValid || pendingAction !== null)}
          busy={checkingOut}
          onBack={onBack}
        />
      }
    >
      <div className="space-y-4">
        {notices}
        <div
          role="radiogroup"
          aria-label="Plan for this organization"
          className={cn("grid gap-2", list.className)}
          style={list.style}
        >
          {offers.map((entry) => {
            const PlanIcon = PLAN_ICON[entry.plan];
            const unsold = entry.plan !== FREE_PLAN_ID && (!entry.selfServe || !entry.available);
            return (
              <OptionTile
                key={entry.plan}
                selected={entry.plan === offer.plan}
                icon={<PlanIcon size={18} weight="duotone" />}
                label={entry.name}
                description={offerLine(entry)}
                onSelect={() => pick(entry.plan)}
                disabled={unsold || checkingOut}
              />
            );
          })}
        </div>
        {paid && sellable && (
          <SeatPicker
            key={offer.plan}
            id={`onboarding-seats-${offer.plan}`}
            offer={offer}
            bounds={bounds}
            seats={seats}
            valid={seatsValid}
            onSeatsChange={setPickedSeats}
            onValidityChange={setSeatsValid}
            disabled={pendingAction !== null}
          />
        )}
        {paid && !bounds.selectable && (
          <p className="text-xs text-muted-foreground">{seatRefusal(bounds.min, offer, usage)}</p>
        )}
      </div>
    </PlanFrame>
  );
}

function offerLine(offer: BillingPlanOfferInfo): string {
  const storage = formatFileSize(offer.storageBytes);
  if (offer.plan === FREE_PLAN_ID) {
    const members = offer.memberCap
      ? `Up to ${countLabel(offer.memberCap, "member")}`
      : "Members by invitation";
    return `${members} and ${storage} of storage.`;
  }
  if (!offer.selfServe || !offer.available || offer.unitAmount === null) {
    return "Not available yet.";
  }
  const price = formatMinorUnits(offer.unitAmount, offer.currency, { trimWhole: true });
  return `${price} per seat per month. ${offer.minSeats} to ${offer.maxSeats} seats, ${storage} of storage per seat.`;
}

function HeldTitle({
  account,
  plans,
  organizationName,
}: {
  account: BillingAccountInfo;
  plans: BillingPlanOfferInfo[];
  organizationName: string;
}) {
  if (account.effectivePlan === FREE_PLAN_ID) {
    return (
      <>
        Payment not <span className="text-primary">finished</span>.
      </>
    );
  }
  return (
    <>
      {organizationName} is on{" "}
      <span className="text-primary">{planName(account.effectivePlan, plans)}</span>.
    </>
  );
}

function HeldLede({
  account,
  plans,
  usage,
}: {
  account: BillingAccountInfo;
  plans: BillingPlanOfferInfo[];
  usage: BillingUsageInfo;
}) {
  // A subscription Stripe still holds without granting its plan, such as one waiting on 3D Secure.
  if (account.effectivePlan === FREE_PLAN_ID) {
    return (
      <>
        The payment for {planName(account.plan, plans)} needs another step. Finish it in Billing
        once setup is done. Until then the organization stays on Free.
      </>
    );
  }
  const parts = [
    account.effectiveSeats ? countLabel(account.effectiveSeats, "seat") : null,
    usage.storageQuotaBytes ? `${formatFileSize(usage.storageQuotaBytes)} of storage` : null,
  ].filter(Boolean);
  return (
    <>
      {parts.length > 0 && `${parts.join(" and ")}. `}
      Change seats or the plan any time in Billing.
    </>
  );
}
