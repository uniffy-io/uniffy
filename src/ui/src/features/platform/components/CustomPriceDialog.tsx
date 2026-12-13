import { useState } from "react";
import { toast } from "sonner";
import { Buildings, UsersThree } from "@phosphor-icons/react";
import { Modal, ModalBody, ModalFooter, ModalHeader } from "@/components/ui/modal";
import { Button } from "@/components/ui/button";
import { NumberInput } from "@/components/ui/number-input";
import { OptionTile } from "@/components/ui/option-tile";
import { Textarea } from "@/components/ui/textarea";
import { PLAN_TO_PROTO } from "@/features/billing/store/billingConverters";
import type { BillingPlanId, BillingPlanOfferInfo } from "@/features/billing/types/billing";
import { platformBillingApi } from "@/features/platform/api/platformBillingApi";
import {
  customPriceFor,
  customPriceInfo,
  customPriceOptionText,
  customPricePlan,
  pricedOffers,
} from "@/features/platform/utils/accountTerms";
import { toastBillingRefusal } from "@/features/platform/utils/billingRefusal";
import { OPERATOR_NOTE_MAX_LENGTH } from "@/features/platform/utils/operatorNote";
import { parsePrice } from "@/features/platform/utils/planTerms";
import { currencyDigits, minorUnitsInput } from "@/shared/utils/currencyFormatting";
import type { PlatformBillingAccount } from "@uniffy/proto/superadmin/v1/platform_billing_pb";

interface CustomPriceDialogProps {
  account: PlatformBillingAccount;
  /** The plans at their list prices. */
  plans: BillingPlanOfferInfo[];
  onClose: () => void;
  onSaved: (account: PlatformBillingAccount) => void;
}

export function CustomPriceDialog({ account, plans, onClose, onSaved }: CustomPriceDialogProps) {
  const offers = pricedOffers(plans);
  const priceInput = (plan: BillingPlanId | undefined) => {
    const offer = offers.find((candidate) => candidate.plan === plan);
    const current = plan ? customPriceFor(account, plan) : null;
    return offer && current !== null ? minorUnitsInput(current, offer.currency) : "";
  };
  const [plan, setPlan] = useState<BillingPlanId | undefined>(() =>
    customPricePlan(account, offers),
  );
  const [amount, setAmount] = useState(() => priceInput(plan));
  const [reason, setReason] = useState("");
  const [submitting, setSubmitting] = useState(false);

  const offer = offers.find((candidate) => candidate.plan === plan);
  const current = plan ? customPriceFor(account, plan) : null;
  const currency = offer?.currency ?? "";
  const price = parsePrice(amount, currency);
  const unitAmount = price.value;
  const amountProblem = amount.trim() !== "" ? price.error : null;
  const canSubmit =
    !submitting &&
    !!offer &&
    unitAmount !== null &&
    unitAmount !== current &&
    reason.trim().length > 0;

  const pickPlan = (next: BillingPlanId) => {
    setPlan(next);
    setAmount(priceInput(next));
  };

  const handleSubmit = async () => {
    if (!canSubmit || plan === undefined || unitAmount === null) return;
    setSubmitting(true);
    try {
      const response = await platformBillingApi.setCustomPrice({
        organizationId: account.organizationId,
        plan: PLAN_TO_PROTO[plan],
        unitAmount: BigInt(unitAmount),
        reason: reason.trim(),
      });
      if (response.account) onSaved(response.account);
      toast.success(`Custom ${offer?.name ?? ""} price saved for ${account.organizationName}`);
      onClose();
    } catch (error) {
      toastBillingRefusal(error, "Could not save the custom price");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal onClose={onClose} closeDisabled={submitting} maxWidth="max-w-lg">
      <ModalHeader
        title="Set custom price"
        description={`A price per seat for ${account.organizationName} only. Checkout and plan switches use it. A live subscription on the plan moves to it at the next renewal, without proration.`}
      />

      <ModalBody>
        <div>
          <span id="custom-price-plan-label" className="mb-1 block text-sm text-muted-foreground">
            Plan
          </span>
          <div
            role="radiogroup"
            aria-labelledby="custom-price-plan-label"
            className="grid grid-cols-1 gap-2 sm:grid-cols-2"
          >
            {offers.map((candidate) => {
              const custom = customPriceInfo(account, candidate.plan);
              return (
                <OptionTile
                  key={candidate.plan}
                  selected={candidate.plan === plan}
                  icon={
                    candidate.plan === "business" ? (
                      <Buildings size={18} weight="duotone" />
                    ) : (
                      <UsersThree size={18} weight="duotone" />
                    )
                  }
                  label={candidate.name}
                  description={customPriceOptionText(candidate, custom)}
                  onSelect={() => pickPlan(candidate.plan)}
                  disabled={submitting}
                />
              );
            })}
          </div>
        </div>

        <div>
          <label htmlFor="custom-price-amount" className="mb-1 block text-sm text-muted-foreground">
            Price per seat per month{currency ? ` (${currency.toUpperCase()})` : ""}
          </label>
          <NumberInput
            id="custom-price-amount"
            min={0}
            step={10 ** -currencyDigits(currency)}
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
            aria-invalid={!!amountProblem}
            aria-describedby="custom-price-help"
            className="sm:max-w-40"
            disabled={submitting || !offer}
          />
          <p id="custom-price-help" className="mt-1 text-xs">
            {amountProblem ? (
              <span className="text-red-600 dark:text-red-400">{amountProblem}</span>
            ) : unitAmount !== null && unitAmount === current ? (
              <span className="text-muted-foreground">This is already its custom price.</span>
            ) : (
              <span className="text-muted-foreground">
                The organization sees this price on the plan. Tell them before their next renewal.
              </span>
            )}
          </p>
        </div>

        <div>
          <label htmlFor="custom-price-reason" className="mb-1 block text-sm text-muted-foreground">
            Reason
          </label>
          <Textarea
            id="custom-price-reason"
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            rows={2}
            maxLength={OPERATOR_NOTE_MAX_LENGTH}
            placeholder="e.g. Nonprofit discount agreed with the owner"
            disabled={submitting}
          />
          <p className="mt-1 text-xs text-muted-foreground">
            Recorded in the platform audit log. The organization never sees it.
          </p>
        </div>
      </ModalBody>

      <ModalFooter>
        <Button type="button" variant="ghost" onClick={onClose} disabled={submitting}>
          Cancel
        </Button>
        <Button type="button" onClick={handleSubmit} loading={submitting} disabled={!canSubmit}>
          Save custom price
        </Button>
      </ModalFooter>
    </Modal>
  );
}
