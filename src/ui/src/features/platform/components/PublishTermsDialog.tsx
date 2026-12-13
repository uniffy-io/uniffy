import { useState } from "react";
import { toast } from "sonner";
import { Modal, ModalBody, ModalFooter, ModalHeader } from "@/components/ui/modal";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { NumberInput } from "@/components/ui/number-input";
import { Textarea } from "@/components/ui/textarea";
import { PLAN_TO_PROTO } from "@/features/billing/store/billingConverters";
import { platformBillingApi } from "@/features/platform/api/platformBillingApi";
import { toastBillingRefusal } from "@/features/platform/utils/billingRefusal";
import { OPERATOR_NOTE_MAX_LENGTH } from "@/features/platform/utils/operatorNote";
import {
  limitChanges,
  minimumCapsLine,
  parseTermsDraft,
  planBelowFree,
  planTermsFromProto,
  sameTerms,
  seatRangeNarrowed,
  termsChanges,
  termsComparison,
  termsDraft,
  termsToProto,
  type PlanTermsInfo,
  type PlanTermsValues,
  type TermsDraft,
  type TermsField,
} from "@/features/platform/utils/planTerms";
import { currencyDigits } from "@/shared/utils/currencyFormatting";
import { cn } from "@/shared/utils/cn";

interface PublishTermsDialogProps {
  plan: PlanTermsInfo;
  /** Every plan's current terms, for the check that no paid plan gives less than Free. */
  plans: PlanTermsInfo[];
  currency: string;
  onClose: () => void;
  /** `raised` when the new version gives some organization a larger cap. */
  onPublished: (plan: PlanTermsInfo, raised: boolean) => void;
}

interface RaiseConfirmProps {
  planName: string;
  before: PlanTermsValues;
  after: PlanTermsValues;
  currency: string;
  /** Some cap grows more than tenfold. */
  tenfold: boolean;
}

/** A raise reaches every organization on the plan at once and cannot be taken back. */
export function RaiseConfirm({ planName, before, after, currency, tenfold }: RaiseConfirmProps) {
  return (
    <div
      className={cn(
        "space-y-2 rounded-lg px-3 py-2 text-sm",
        tenfold
          ? "bg-red-100 text-red-800 dark:bg-red-900/30 dark:text-red-400"
          : "bg-yellow-100 text-yellow-800 dark:bg-yellow-900/30 dark:text-yellow-400",
      )}
      role="alert"
      data-testid="publish-raise-confirm"
      data-tone={tenfold ? "danger" : "warning"}
    >
      <p className="font-medium">
        {tenfold
          ? "A limit grows more than tenfold. Check for a typo before you publish."
          : `This raises limits for every ${planName} organization.`}
      </p>
      <dl className="space-y-1 text-xs">
        {limitChanges(before, after, currency).map((change) => (
          <div key={change.label} className="flex flex-wrap gap-x-1.5">
            <dt>{change.label}:</dt>
            <dd className="tabular-nums">
              <span className="font-medium">{change.after}</span> (was {change.before})
            </dd>
          </div>
        ))}
      </dl>
      <p className="text-xs">
        Organizations on {planName} get the higher limits now. They keep them even if a later
        version lowers them again.
      </p>
    </div>
  );
}

interface TermsInputProps {
  id: string;
  label: string;
  value: string;
  error: string | undefined;
  onChange: (value: string) => void;
  disabled: boolean;
  step?: number;
}

function TermsInput({ id, label, value, error, onChange, disabled, step = 1 }: TermsInputProps) {
  return (
    <div>
      <label htmlFor={id} className="mb-1 block text-sm text-muted-foreground">
        {label}
      </label>
      <NumberInput
        id={id}
        inputMode={step < 1 ? "decimal" : "numeric"}
        min={0}
        step={step}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        aria-invalid={!!error}
        aria-describedby={`${id}-error`}
        disabled={disabled}
      />
      {error && (
        <p id={`${id}-error`} className="mt-1 text-xs text-red-600 dark:text-red-400">
          {error}
        </p>
      )}
    </div>
  );
}

export function PublishTermsDialog({
  plan,
  plans,
  currency,
  onClose,
  onPublished,
}: PublishTermsDialogProps) {
  const current = plan.current.terms;
  const nextVersion = plan.current.version + 1;
  const [draft, setDraft] = useState(() => termsDraft(current, currency));
  const [note, setNote] = useState("");
  const [submitting, setSubmitting] = useState(false);
  // A raise sticks with every organization that gets it, so it takes a second look.
  const [confirmingRaise, setConfirmingRaise] = useState(false);

  const { terms, errors } = parseTermsDraft(draft, plan.soldPerSeat, currency);
  const unchanged = terms !== null && sameTerms(terms, current);
  const belowFree = terms ? planBelowFree(plans, plan.plan, terms) : null;
  const changes = terms ? termsChanges(current, terms, currency) : [];
  const comparison = terms ? termsComparison(current, terms) : null;
  const priceChanged = terms !== null && terms.unitAmount !== current.unitAmount;
  const canSubmit =
    !submitting && terms !== null && !unchanged && !belowFree && note.trim().length > 0;

  const edit = (field: TermsField) => (value: string) =>
    setDraft((previous: TermsDraft) => ({ ...previous, [field]: value }));

  const handleSubmit = async () => {
    if (!canSubmit || !terms) return;
    const raised = comparison?.raised ?? false;
    if (raised && !confirmingRaise) {
      setConfirmingRaise(true);
      return;
    }
    setSubmitting(true);
    try {
      const response = await platformBillingApi.publishPlanTerms({
        plan: PLAN_TO_PROTO[plan.plan],
        terms: termsToProto(terms),
        note: note.trim(),
      });
      const published = response.plan ? planTermsFromProto(response.plan) : null;
      if (published) onPublished(published, raised);
      const version = `${plan.name} version ${published?.current.version ?? nextVersion} published`;
      toast.success(
        raised ? `${version}. Higher limits reach organizations in the background` : version,
      );
      onClose();
    } catch (error) {
      toastBillingRefusal(error, "Could not publish the terms");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal onClose={onClose} closeDisabled={submitting} maxWidth="max-w-lg">
      <ModalHeader
        title={`Publish ${plan.name} terms`}
        description={`Saved as version ${nextVersion}. Version ${plan.current.version} stays on record for the organizations that hold it.`}
      />

      <ModalBody>
        {confirmingRaise && terms && comparison ? (
          <RaiseConfirm
            planName={plan.name}
            before={current}
            after={terms}
            currency={currency}
            tenfold={comparison.tenfold}
          />
        ) : (
          <>
            {plan.soldPerSeat ? (
              <>
                <TermsInput
                  id="terms-price"
                  label={`Price per seat per month${currency ? ` (${currency.toUpperCase()})` : ""}`}
                  value={draft.price}
                  error={errors.price}
                  onChange={edit("price")}
                  disabled={submitting}
                  step={10 ** -currencyDigits(currency)}
                />
                <div className="grid grid-cols-2 gap-4">
                  <TermsInput
                    id="terms-min-seats"
                    label="Fewest seats"
                    value={draft.minSeats}
                    error={errors.minSeats}
                    onChange={edit("minSeats")}
                    disabled={submitting}
                  />
                  <TermsInput
                    id="terms-max-seats"
                    label="Most seats"
                    value={draft.maxSeats}
                    error={errors.maxSeats}
                    onChange={edit("maxSeats")}
                    disabled={submitting}
                  />
                </div>
              </>
            ) : (
              <TermsInput
                id="terms-member-cap"
                label="Member cap"
                value={draft.memberCap}
                error={errors.memberCap}
                onChange={edit("memberCap")}
                disabled={submitting}
              />
            )}

            <div>
              <TermsInput
                id="terms-storage"
                label={draft.storagePerSeat ? "Storage per seat in GB" : "Storage in GB"}
                value={draft.storageGib}
                error={errors.storageGib}
                onChange={edit("storageGib")}
                disabled={submitting}
              />
              {plan.soldPerSeat && (
                <Checkbox
                  className="mt-2"
                  label="Per seat, pooled across the organization"
                  checked={draft.storagePerSeat}
                  onChange={(e) =>
                    setDraft((previous) => ({ ...previous, storagePerSeat: e.target.checked }))
                  }
                  disabled={submitting}
                />
              )}
            </div>

            {terms && (
              <div
                className="space-y-2 rounded-lg bg-muted/50 p-3 text-sm"
                data-testid="publish-terms-preview"
              >
                <p className="font-medium text-foreground">{minimumCapsLine(plan.name, terms)}</p>
                {unchanged ? (
                  <p className="text-xs text-muted-foreground">
                    Change at least one term to publish a new version.
                  </p>
                ) : (
                  <>
                    <dl className="space-y-1 text-xs">
                      {changes.map((change) => (
                        <div key={change.label} className="flex flex-wrap gap-x-1.5">
                          <dt className="text-muted-foreground">{change.label}:</dt>
                          <dd className="text-foreground">
                            {change.before} <span className="text-muted-foreground">to</span>{" "}
                            {change.after}
                          </dd>
                        </div>
                      ))}
                    </dl>
                    <ul className="space-y-1 text-xs text-muted-foreground">
                      {comparison?.raised && (
                        <li>
                          Higher limits reach every organization on the plan in the background,
                          without waiting for a renewal, and stay through later cuts.
                        </li>
                      )}
                      {comparison?.cut && (
                        <li>
                          Lower limits reach new purchases only: a new subscription or a switch to{" "}
                          {plan.name}. Organizations already on it keep their limits, also when you
                          move them to the new price, unless you apply the current limits with the
                          move.
                        </li>
                      )}
                      {seatRangeNarrowed(current, terms) && (
                        <li>
                          A narrower seat range reaches new purchases only. Organizations on the
                          plan can still buy the seats they could before.
                        </li>
                      )}
                      {plan.soldPerSeat && priceChanged && (
                        <li>Existing subscribers keep their price until you move them.</li>
                      )}
                      {plan.soldPerSeat && <li>A new Stripe price is created for this version.</li>}
                    </ul>
                  </>
                )}
              </div>
            )}

            {belowFree && (
              <p
                className="rounded-lg bg-red-100 px-3 py-2 text-xs text-red-800 dark:bg-red-900/30 dark:text-red-400"
                role="alert"
              >
                At its fewest seats {belowFree.name} would give less than Free. Every paid plan must
                give at least the Free members and storage.
              </p>
            )}

            <div>
              <label htmlFor="terms-note" className="mb-1 block text-sm text-muted-foreground">
                Note
              </label>
              <Textarea
                id="terms-note"
                value={note}
                onChange={(e) => setNote(e.target.value)}
                rows={2}
                maxLength={OPERATOR_NOTE_MAX_LENGTH}
                placeholder="e.g. More storage per seat from January"
                disabled={submitting}
              />
              <p className="mt-1 text-xs text-muted-foreground">
                Stored with the version and in the platform audit log.
              </p>
            </div>
          </>
        )}
      </ModalBody>

      <ModalFooter>
        {confirmingRaise ? (
          <Button
            type="button"
            variant="ghost"
            onClick={() => setConfirmingRaise(false)}
            disabled={submitting}
          >
            Back
          </Button>
        ) : (
          <Button type="button" variant="ghost" onClick={onClose} disabled={submitting}>
            Cancel
          </Button>
        )}
        <Button
          type="button"
          variant={confirmingRaise ? (comparison?.tenfold ? "destructive" : "warning") : "default"}
          onClick={handleSubmit}
          loading={submitting}
          disabled={!canSubmit}
        >
          Publish version {nextVersion}
        </Button>
      </ModalFooter>
    </Modal>
  );
}
