import { useState } from "react";
import { toast } from "sonner";
import { ArrowSquareOut } from "@phosphor-icons/react";
import { Button } from "@/components/ui/button";
import { Modal, ModalBody, ModalFooter, ModalHeader } from "@/components/ui/modal";
import { Skeleton } from "@/components/ui/skeleton";
import { SeatStepper } from "@/features/billing/components/SeatStepper";
import { useBillingActions } from "@/features/billing/hooks/useBilling";
import { useSubscriptionPreview } from "@/features/billing/hooks/useSubscriptionPreview";
import type {
  BillingAccountInfo,
  BillingPlanOfferInfo,
  BillingUsageInfo,
  SubscriptionPreviewInfo,
} from "@/features/billing/types/billing";
import { formatMinorUnits } from "@/shared/utils/currencyFormatting";
import {
  changeOutcome,
  paymentActionLabel,
  paymentIssueMessage,
  type ChangeOutcome,
} from "@/features/billing/utils/pendingChange";
import { membersLabel, seatRangeNote, seatRefusal } from "@/features/billing/utils/seats";
import { changeUnitAmount } from "@/features/billing/utils/subscription";
import { formatDateFull, formatDateTimeFull } from "@/shared/utils/dateFormatting";
import { openInNewTab } from "@/shared/utils/navigation";

interface SubscriptionChangeDialogProps {
  account: BillingAccountInfo;
  /** The plan after the change: the current one for a seat change, another for a switch. */
  offer: BillingPlanOfferInfo;
  usage: BillingUsageInfo;
  onClose: () => void;
  /** The owner opened Stripe's payment page for a change that waits; the page watches for it. */
  onPaymentOpened: () => void;
}

/**
 * Seat change or plan switch on a live subscription, priced by Stripe before it applies. An
 * increase whose charge needs the bank's confirmation, or was declined, turns into a pointer to
 * the hosted payment page.
 */
export function SubscriptionChangeDialog(props: SubscriptionChangeDialogProps) {
  const [waiting, setWaiting] = useState<Extract<ChangeOutcome, { kind: "waiting" }> | null>(null);
  if (waiting) {
    return (
      <PaymentWaitingDialog
        account={props.account}
        outcome={waiting}
        onClose={props.onClose}
        onPaymentOpened={props.onPaymentOpened}
      />
    );
  }
  return <ChangeForm {...props} onWaiting={setWaiting} />;
}

function ChangeForm({
  account,
  offer,
  usage,
  onClose,
  onWaiting,
}: SubscriptionChangeDialogProps & {
  onWaiting: (outcome: Extract<ChangeOutcome, { kind: "waiting" }>) => void;
}) {
  const { pendingAction, changeSubscription } = useBillingActions();
  const switching = offer.plan !== account.plan;
  const unitAmount = changeUnitAmount(account, offer);
  const currentSeats = account.seats ?? offer.minSeats;
  const [seats, setSeats] = useState(() =>
    Math.min(Math.max(currentSeats, offer.minSeats, usage.activeMembers), offer.maxSeats),
  );
  // A count typed outside the range never reaches `seats`, so it refuses here instead.
  const [entryValid, setEntryValid] = useState(true);
  const refusal = entryValid
    ? seatRefusal(seats, offer, usage)
    : seatRangeNote(offer.name, Math.max(offer.minSeats, 1), offer.maxSeats);
  const changed = switching || seats !== currentSeats;
  const { preview, error, loading } = useSubscriptionPreview(
    offer.plan,
    seats,
    changed && refusal === null,
  );
  const saving = pendingAction === "update";
  const stepperId = "billing-change-seats";

  const submit = async () => {
    const result = await changeSubscription({ plan: offer.plan, seats });
    if (!result) return;
    const outcome = changeOutcome(result);
    if (outcome.kind === "waiting") {
      onWaiting(outcome);
      return;
    }
    toast.success(switching ? `Switched to ${offer.name}.` : `Seats updated to ${seats}.`);
    onClose();
  };

  return (
    <Modal onClose={onClose} closeDisabled={saving} maxWidth="max-w-md">
      <ModalHeader
        title={switching ? `Switch to ${offer.name}` : "Change seats"}
        description="The difference for this period is prorated."
      />
      <ModalBody>
        <div>
          <label htmlFor={stepperId} className="mb-1 block text-sm text-muted-foreground">
            Seats
          </label>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <SeatStepper
              id={stepperId}
              value={seats}
              min={Math.max(offer.minSeats, 1)}
              max={offer.maxSeats}
              onChange={setSeats}
              onValidityChange={setEntryValid}
              disabled={saving}
            />
            {unitAmount !== null && (
              <p className="text-sm tabular-nums text-muted-foreground">
                {formatMinorUnits(seats * unitAmount, offer.currency)} per month
              </p>
            )}
          </div>
          <p
            className={
              refusal
                ? "mt-2 text-xs text-red-600 dark:text-red-400"
                : "mt-2 text-xs text-muted-foreground"
            }
            role={refusal ? "alert" : undefined}
            data-testid="billing-seat-note"
          >
            {refusal ??
              `${membersLabel(usage, true)}. ${offer.name} allows ${offer.minSeats} to ${offer.maxSeats} seats.`}
          </p>
        </div>

        <PreviewSummary
          changed={changed}
          refused={refusal !== null}
          loading={loading}
          error={error}
          preview={preview}
          currency={preview?.currency ?? offer.currency}
        />
      </ModalBody>
      <ModalFooter>
        <Button variant="ghost" onClick={onClose} disabled={saving}>
          Cancel
        </Button>
        <Button
          variant="default"
          onClick={() => void submit()}
          loading={saving}
          disabled={!changed || refusal !== null || loading || preview === null || saving}
          data-testid="billing-change-confirm"
        >
          {switching ? `Switch to ${offer.name}` : "Update seats"}
        </Button>
      </ModalFooter>
    </Modal>
  );
}

function PreviewSummary({
  changed,
  refused,
  loading,
  error,
  preview,
  currency,
}: {
  changed: boolean;
  refused: boolean;
  loading: boolean;
  error: string | null;
  preview: SubscriptionPreviewInfo | null;
  currency: string;
}) {
  if (!changed) {
    return (
      <p className="rounded-lg bg-muted/50 p-3 text-sm text-muted-foreground">
        Pick a different seat count to see the price.
      </p>
    );
  }
  if (refused) return null;
  if (error) {
    return (
      <p className="rounded-lg bg-muted/50 p-3 text-sm text-red-600 dark:text-red-400" role="alert">
        {error}
      </p>
    );
  }
  const ready = loading ? null : preview;
  return (
    <div className="space-y-2 rounded-lg bg-muted/50 p-3 text-sm" data-testid="billing-preview">
      <dl className="space-y-2">
        <PreviewRow
          label={ready ? (ready.increase ? "Charged now" : "Credited on the next invoice") : null}
          amount={ready ? (ready.increase ? ready.chargedNow : ready.nextInvoiceCredit) : null}
          currency={currency}
          testId="billing-preview-settlement"
        />
        <PreviewRow
          label={ready?.nextAt ? `Next invoice on ${formatDateFull(ready.nextAt)}` : "Next invoice"}
          amount={ready ? ready.nextAmount : null}
          currency={currency}
          testId="billing-preview-next"
        />
      </dl>
      {ready && (
        <p className="text-xs text-muted-foreground">
          {ready.increase
            ? "The card on file is charged now. The change applies once the payment goes through."
            : "Nothing is charged now. The credit comes off the next invoice."}
        </p>
      )}
    </div>
  );
}

function PaymentWaitingDialog({
  account,
  outcome,
  onClose,
  onPaymentOpened,
}: {
  account: BillingAccountInfo;
  outcome: Extract<ChangeOutcome, { kind: "waiting" }>;
  onClose: () => void;
  onPaymentOpened: () => void;
}) {
  const { url, issue } = outcome;
  const openPaymentPage = () => {
    if (!url) return;
    openInNewTab(url);
    onPaymentOpened();
    onClose();
  };

  return (
    <Modal onClose={onClose} maxWidth="max-w-md">
      <ModalHeader
        title="Payment needed"
        description="Nothing changes until the payment goes through."
      />
      <ModalBody>
        <div className="space-y-2 text-sm" data-testid="billing-change-waiting">
          <p className="text-foreground">{paymentIssueMessage(issue)}</p>
          <p className="text-muted-foreground">
            {url
              ? "Stripe opens the payment in a new tab. This page updates once it goes through."
              : "Finish the payment from the current plan card."}
            {account.pendingExpiresAt &&
              ` The change waits until ${formatDateTimeFull(account.pendingExpiresAt)}.`}
          </p>
        </div>
      </ModalBody>
      <ModalFooter>
        <Button variant="ghost" onClick={onClose}>
          {url ? "Pay later" : "Close"}
        </Button>
        {url && (
          <Button variant="default" onClick={openPaymentPage} data-testid="billing-change-pay">
            <ArrowSquareOut size={16} weight="bold" />
            {paymentActionLabel(issue)}
          </Button>
        )}
      </ModalFooter>
    </Modal>
  );
}

function PreviewRow({
  label,
  amount,
  currency,
  testId,
}: {
  label: string | null;
  amount: number | null;
  currency: string;
  testId: string;
}) {
  return (
    <div className="flex items-baseline justify-between gap-3" data-testid={testId}>
      <dt className="text-muted-foreground">{label ?? <Skeleton className="h-4 w-32" />}</dt>
      <dd className="font-medium tabular-nums text-foreground">
        {amount === null ? <Skeleton className="h-4 w-16" /> : formatMinorUnits(amount, currency)}
      </dd>
    </div>
  );
}
