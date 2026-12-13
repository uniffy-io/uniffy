import { useState } from "react";
import { toast } from "sonner";
import { timestampFromDate } from "@bufbuild/protobuf/wkt";
import { Modal, ModalBody, ModalFooter, ModalHeader } from "@/components/ui/modal";
import { Button } from "@/components/ui/button";
import { DatePicker } from "@/components/ui/date-picker";
import { NumberInput } from "@/components/ui/number-input";
import { Textarea } from "@/components/ui/textarea";
import { extrasNotice } from "@/features/billing/utils/subscription";
import { platformBillingApi } from "@/features/platform/api/platformBillingApi";
import {
  parseSpecialTermsDraft,
  specialTermsDraft,
  specialTermsSetOn,
  specialTermsSummary,
  type SpecialTermsDraft,
} from "@/features/platform/utils/accountTerms";
import { toastBillingRefusal } from "@/features/platform/utils/billingRefusal";
import { OPERATOR_NOTE_MAX_LENGTH } from "@/features/platform/utils/operatorNote";
import { getEffectiveTimeZone } from "@/shared/utils/timezone";
import type { PlatformBillingAccount } from "@uniffy/proto/superadmin/v1/platform_billing_pb";

interface SpecialTermsDialogProps {
  account: PlatformBillingAccount;
  onClose: () => void;
  onSaved: (account: PlatformBillingAccount) => void;
}

function FieldError({ id, message }: { id: string; message: string | undefined }) {
  if (!message) return null;
  return (
    <p id={id} className="mt-1 text-xs text-red-600 dark:text-red-400">
      {message}
    </p>
  );
}

export function SpecialTermsDialog({ account, onClose, onSaved }: SpecialTermsDialogProps) {
  const editing = account.specialTerms !== undefined;
  // Read once per opening: the zone and today anchor the end date the operator picks.
  const [zone] = useState(getEffectiveTimeZone);
  const [openedAt] = useState(() => new Date());
  const [draft, setDraft] = useState(() => specialTermsDraft(account.specialTerms, zone));
  const [reason, setReason] = useState("");
  const [submitting, setSubmitting] = useState(false);

  const { values, errors } = parseSpecialTermsDraft(draft, zone, openedAt);
  const tenantNotice = values
    ? extrasNotice({
        extraMembers: values.extraMembers ?? null,
        extraStorageGib: values.extraStorageGib ?? null,
        specialUntil: values.until?.toISOString() ?? null,
      })
    : null;
  const canSubmit = !submitting && values !== null && reason.trim().length > 0;

  const edit = (field: keyof SpecialTermsDraft) => (value: string) =>
    setDraft((previous) => ({ ...previous, [field]: value }));

  const handleSubmit = async () => {
    if (!canSubmit || !values) return;
    setSubmitting(true);
    try {
      const response = await platformBillingApi.setSpecialTerms({
        organizationId: account.organizationId,
        extraMembers: values.extraMembers,
        extraStorageGib: values.extraStorageGib,
        minSeats: values.minSeats,
        maxSeats: values.maxSeats,
        until: values.until ? timestampFromDate(values.until) : undefined,
        reason: reason.trim(),
      });
      if (response.account) onSaved(response.account);
      toast.success(
        editing
          ? `Special terms updated for ${account.organizationName}`
          : `Special terms set for ${account.organizationName}`,
      );
      onClose();
    } catch (error) {
      toastBillingRefusal(error, "Could not save the special terms");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal onClose={onClose} closeDisabled={submitting} maxWidth="max-w-lg">
      <ModalHeader
        title={editing ? "Edit special terms" : "Set special terms"}
        description={`Extra members, extra storage or a seat range for ${account.organizationName} only. The limits move at once. Saving replaces any special terms it holds.`}
      />

      <ModalBody>
        {account.specialTerms && (
          <p
            className="rounded-lg bg-muted/50 p-3 text-xs text-muted-foreground"
            data-testid="special-terms-in-force"
          >
            In force: {specialTermsSummary(account.specialTerms)}.{" "}
            {specialTermsSetOn(account.specialTerms)}
          </p>
        )}

        <div>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label htmlFor="special-members" className="mb-1 block text-sm text-muted-foreground">
                Extra members <span className="text-subtle-foreground">(optional)</span>
              </label>
              <NumberInput
                id="special-members"
                inputMode="numeric"
                min={0}
                step={1}
                value={draft.extraMembers}
                onChange={(e) => edit("extraMembers")(e.target.value)}
                aria-invalid={!!errors.extraMembers}
                aria-describedby="special-members-error"
                disabled={submitting}
              />
              <FieldError id="special-members-error" message={errors.extraMembers} />
            </div>
            <div>
              <label htmlFor="special-storage" className="mb-1 block text-sm text-muted-foreground">
                Extra storage in GB <span className="text-subtle-foreground">(optional)</span>
              </label>
              <NumberInput
                id="special-storage"
                inputMode="numeric"
                min={0}
                step={1}
                value={draft.extraStorageGib}
                onChange={(e) => edit("extraStorageGib")(e.target.value)}
                aria-invalid={!!errors.extraStorageGib}
                aria-describedby="special-storage-error"
                disabled={submitting}
              />
              <FieldError id="special-storage-error" message={errors.extraStorageGib} />
            </div>
          </div>
          <p className="mt-1 text-xs text-muted-foreground">
            Extras add to the plan&apos;s limits, on Free as well.
          </p>
        </div>

        <div>
          <span className="mb-1 block text-sm text-muted-foreground">
            Seat range <span className="text-subtle-foreground">(optional)</span>
          </span>
          <div className="grid grid-cols-2 gap-4">
            <NumberInput
              aria-label="Fewest seats"
              placeholder="Fewest"
              inputMode="numeric"
              min={1}
              step={1}
              value={draft.minSeats}
              onChange={(e) => edit("minSeats")(e.target.value)}
              aria-invalid={!!errors.minSeats}
              aria-describedby="special-seats-help"
              disabled={submitting}
            />
            <NumberInput
              aria-label="Most seats"
              placeholder="Most"
              inputMode="numeric"
              min={1}
              step={1}
              value={draft.maxSeats}
              onChange={(e) => edit("maxSeats")(e.target.value)}
              aria-invalid={!!errors.maxSeats}
              aria-describedby="special-seats-help"
              disabled={submitting}
            />
          </div>
          <p id="special-seats-help" className="mt-1 text-xs">
            {errors.minSeats || errors.maxSeats ? (
              <span className="text-red-600 dark:text-red-400">
                {errors.minSeats ?? errors.maxSeats}
              </span>
            ) : (
              <span className="text-muted-foreground">
                Replaces the seat range of every paid plan for this organization, in checkout, seat
                changes and complimentary plans.
              </span>
            )}
          </p>
        </div>

        <div>
          <span className="mb-1 block text-sm text-muted-foreground">
            Ends on <span className="text-subtle-foreground">(optional)</span>
          </span>
          <DatePicker
            value={draft.untilDay}
            onChange={edit("untilDay")}
            placeholder="No end date"
            className="sm:max-w-64"
            disabled={submitting}
          />
          <p className="mt-1 text-xs">
            {errors.untilDay ? (
              <span className="text-red-600 dark:text-red-400">{errors.untilDay}</span>
            ) : (
              <span className="text-muted-foreground">
                {draft.untilDay
                  ? "The terms hold through the end of that day. Then the limits fall back to the plan's."
                  : "Without an end date they hold until you end them."}
              </span>
            )}
          </p>
        </div>

        {tenantNotice && (
          <p className="rounded-lg bg-muted/50 p-3 text-xs text-muted-foreground">
            The organization sees: {tenantNotice}
          </p>
        )}

        <div>
          <label htmlFor="special-reason" className="mb-1 block text-sm text-muted-foreground">
            Reason
          </label>
          <Textarea
            id="special-reason"
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            rows={2}
            maxLength={OPERATOR_NOTE_MAX_LENGTH}
            placeholder="e.g. Pilot needs room for the whole department"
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
          {editing ? "Save special terms" : "Set special terms"}
        </Button>
      </ModalFooter>
    </Modal>
  );
}
