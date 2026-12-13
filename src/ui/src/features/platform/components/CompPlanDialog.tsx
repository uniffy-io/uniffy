import { useMemo, useState } from "react";
import { toast } from "sonner";
import { Buildings, UsersThree, Warning } from "@phosphor-icons/react";
import { timestampDate, timestampFromDate } from "@bufbuild/protobuf/wkt";
import { Modal, ModalBody, ModalFooter, ModalHeader } from "@/components/ui/modal";
import { Button } from "@/components/ui/button";
import { DatePicker } from "@/components/ui/date-picker";
import { NumberInput } from "@/components/ui/number-input";
import { OptionTile } from "@/components/ui/option-tile";
import { Textarea } from "@/components/ui/textarea";
import { platformBillingApi } from "@/features/platform/api/platformBillingApi";
import { freeCaps } from "@/features/platform/utils/accountTerms";
import { toastBillingRefusal } from "@/features/platform/utils/billingRefusal";
import {
  compDefaults,
  compOffers,
  dayInZone,
  endOfDayInstant,
  seatsError,
  untilError,
} from "@/features/platform/utils/billingAccounts";
import { OPERATOR_NOTE_MAX_LENGTH } from "@/features/platform/utils/operatorNote";
import { formatFileSize } from "@/shared/utils/dateFormatting";
import { getEffectiveTimeZone } from "@/shared/utils/timezone";
import { PLAN_TO_PROTO } from "@/features/billing/store/billingConverters";
import type { BillingPlanId, BillingPlanOfferInfo } from "@/features/billing/types/billing";
import { entitledCaps, offerCapsTerms } from "@/features/billing/utils/caps";
import type { PlatformBillingAccount } from "@uniffy/proto/superadmin/v1/platform_billing_pb";

interface CompPlanDialogProps {
  account: PlatformBillingAccount;
  plans: BillingPlanOfferInfo[];
  onClose: () => void;
  onSaved: (account: PlatformBillingAccount) => void;
}

function offerDescription(offer: BillingPlanOfferInfo): string {
  const storage = formatFileSize(offer.storageBytes);
  const perSeat = offer.storagePerSeat ? ` and ${storage} per seat` : `. ${storage} pooled`;
  return `${offer.minSeats} to ${offer.maxSeats} seats${perSeat}.`;
}

export function CompPlanDialog({ account, plans, onClose, onSaved }: CompPlanDialogProps) {
  const offers = useMemo(
    () => compOffers(plans, account.specialTerms),
    [plans, account.specialTerms],
  );
  const editing = account.compPlan !== undefined;
  // Read once per opening: the zone and today anchor the end date the operator picks.
  const [zone] = useState(getEffectiveTimeZone);
  const [openedAt] = useState(() => new Date());
  const [draft] = useState(() => compDefaults(account, offers));
  const [plan, setPlan] = useState<BillingPlanId | undefined>(draft?.plan);
  const [seats, setSeats] = useState(draft ? String(draft.seats) : "");
  const [untilDay, setUntilDay] = useState(() =>
    account.compUntil ? dayInZone(timestampDate(account.compUntil), zone) : "",
  );
  const [reason, setReason] = useState("");
  const [submitting, setSubmitting] = useState(false);

  const offer = offers.find((candidate) => candidate.plan === plan);
  const seatProblem = seatsError(seats, offer);
  const untilProblem = untilError(untilDay, zone, openedAt);
  // A grant pins the plan's current version, so it alone sets the comp's caps.
  const caps =
    offer && !seatProblem
      ? entitledCaps([offerCapsTerms(offer)], Number(seats), account.specialTerms, freeCaps(plans))
      : null;
  const belowMembers = caps !== null && caps.members < account.activeMembers;
  const canSubmit =
    !submitting && !!offer && !seatProblem && !untilProblem && reason.trim().length > 0;

  const handleSubmit = async () => {
    if (!canSubmit || plan === undefined) return;
    setSubmitting(true);
    try {
      const response = await platformBillingApi.setComp({
        organizationId: account.organizationId,
        plan: PLAN_TO_PROTO[plan],
        seats: Number(seats),
        until: untilDay ? timestampFromDate(endOfDayInstant(untilDay, zone)) : undefined,
        reason: reason.trim(),
      });
      if (response.account) onSaved(response.account);
      toast.success(
        editing
          ? `Complimentary plan updated for ${account.organizationName}`
          : `Complimentary plan granted to ${account.organizationName}`,
      );
      onClose();
    } catch (error) {
      toastBillingRefusal(error, "Could not save the complimentary plan");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal onClose={onClose} closeDisabled={submitting} maxWidth="max-w-lg">
      <ModalHeader
        title={editing ? "Edit complimentary plan" : "Grant complimentary plan"}
        description={`${account.organizationName} gets the plan without payment. Where a subscription gives more, the larger limits apply.`}
      />

      <ModalBody>
        <div>
          <span id="comp-plan-label" className="block text-sm text-muted-foreground mb-1">
            Plan
          </span>
          <div
            role="radiogroup"
            aria-labelledby="comp-plan-label"
            className="grid grid-cols-1 sm:grid-cols-2 gap-2"
          >
            {offers.map((candidate) => (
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
                description={offerDescription(candidate)}
                onSelect={() => setPlan(candidate.plan)}
                disabled={submitting}
              />
            ))}
          </div>
        </div>

        <div>
          <label htmlFor="comp-seats" className="block text-sm text-muted-foreground mb-1">
            Seats
          </label>
          <NumberInput
            id="comp-seats"
            inputMode="numeric"
            min={offer?.minSeats}
            max={offer?.maxSeats}
            step={1}
            value={seats}
            onChange={(e) => setSeats(e.target.value)}
            aria-invalid={seats.trim() !== "" && !!seatProblem}
            aria-describedby="comp-seats-help"
            className="sm:max-w-40"
            disabled={submitting}
          />
          <p id="comp-seats-help" className="text-xs mt-1">
            {seats.trim() !== "" && seatProblem ? (
              <span className="text-red-600 dark:text-red-400">{seatProblem}</span>
            ) : caps ? (
              <span className="text-muted-foreground">
                Caps become {caps.members} {caps.members === 1 ? "member" : "members"} and{" "}
                {formatFileSize(caps.storageBytes)} of storage.
              </span>
            ) : null}
          </p>
        </div>

        <div>
          <span className="block text-sm text-muted-foreground mb-1">
            Ends on <span className="text-subtle-foreground">(optional)</span>
          </span>
          <DatePicker
            value={untilDay}
            onChange={setUntilDay}
            placeholder="No end date"
            className="sm:max-w-64"
            disabled={submitting}
          />
          <p className="text-xs mt-1">
            {untilProblem ? (
              <span className="text-red-600 dark:text-red-400">{untilProblem}</span>
            ) : (
              <span className="text-muted-foreground">
                {untilDay
                  ? "The complimentary plan holds through the end of that day."
                  : "Without an end date it holds until you end it."}
              </span>
            )}
          </p>
        </div>

        {belowMembers && (
          <div className="flex items-start gap-2 rounded-lg px-3 py-2 text-xs bg-yellow-100 text-yellow-800 dark:bg-yellow-900/30 dark:text-yellow-400">
            <Warning size={14} weight="fill" className="mt-0.5 shrink-0" />
            <span>
              The organization has {account.activeMembers} active members. It will be over its
              member limit and cannot invite anyone until seats go up.
            </span>
          </div>
        )}

        <div>
          <label htmlFor="comp-reason" className="block text-sm text-muted-foreground mb-1">
            Reason
          </label>
          <Textarea
            id="comp-reason"
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            rows={2}
            maxLength={OPERATOR_NOTE_MAX_LENGTH}
            placeholder="e.g. Design partner through March"
            disabled={submitting}
          />
          <p className="text-xs text-muted-foreground mt-1">
            Recorded in the audit log. The organization never sees it.
          </p>
        </div>
      </ModalBody>

      <ModalFooter>
        <Button type="button" variant="ghost" onClick={onClose} disabled={submitting}>
          Cancel
        </Button>
        <Button type="button" onClick={handleSubmit} loading={submitting} disabled={!canSubmit}>
          {editing ? "Save complimentary plan" : "Grant complimentary plan"}
        </Button>
      </ModalFooter>
    </Modal>
  );
}
