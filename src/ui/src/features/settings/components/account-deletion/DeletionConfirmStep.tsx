import { Input } from "@/components/ui/input";
import { BillingNotice } from "@/features/billing/components/BillingNotice";
import { ReauthFields } from "@/features/auth/components/ReauthFields";
import type { SecondFactorMethod } from "@/features/auth/utils/secondFactor";
import type {
  AccountDeletionPreview,
  DeletionConfirmation,
  DeletionRefusal,
} from "@/features/settings/utils/accountDeletion";
import { formatDateTimeWithZone } from "@/shared/utils/dateFormatting";

const LABEL_CLASS = "mb-1 block text-sm text-muted-foreground";

function scheduleLine({ graceDays, scheduledFor }: AccountDeletionPreview): string {
  if (graceDays <= 0) return "Your account is erased within the hour. This cannot be undone.";
  return scheduledFor
    ? `Confirming locks your account now and erases it on ${formatDateTimeWithZone(scheduledFor)}.`
    : "Confirming locks your account now and erases it after the grace period.";
}

interface DeletionConfirmStepProps {
  preview: AccountDeletionPreview;
  email: string;
  secondFactorRequired: boolean;
  confirmation: DeletionConfirmation;
  onChange: (changes: Partial<DeletionConfirmation>) => void;
  method: SecondFactorMethod;
  onMethodChange: (method: SecondFactorMethod) => void;
  refusal: DeletionRefusal | null;
  disabled: boolean;
}

export function DeletionConfirmStep({
  preview,
  email,
  secondFactorRequired,
  confirmation,
  onChange,
  method,
  onMethodChange,
  refusal,
  disabled,
}: DeletionConfirmStepProps) {
  return (
    <>
      <p className="text-sm text-foreground" data-testid="delete-account-schedule">
        {scheduleLine(preview)}
      </p>

      <ReauthFields
        idPrefix="delete-account"
        email={email}
        secondFactorRequired={secondFactorRequired}
        password={confirmation.password}
        onPasswordChange={(password) => onChange({ password })}
        code={confirmation.code}
        onCodeChange={(code) => onChange({ code })}
        method={method}
        onMethodChange={onMethodChange}
        disabled={disabled}
        autoFocus
      />

      <div>
        <label htmlFor="delete-account-email" className={LABEL_CLASS}>
          Type <span className="font-mono text-foreground break-all">{email}</span> to confirm
        </label>
        <Input
          id="delete-account-email"
          type="text"
          value={confirmation.typedEmail}
          onChange={(event) => onChange({ typedEmail: event.target.value })}
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          className="font-mono"
          disabled={disabled}
          data-testid="delete-account-email"
        />
      </div>

      {refusal?.kind === "unconfirmed" && (
        <BillingNotice tone="warning" testId="delete-account-unconfirmed">
          {refusal.message}
        </BillingNotice>
      )}
      {refusal?.message && refusal.kind !== "unconfirmed" && (
        <div
          role="alert"
          className="rounded-md border border-red-500/40 bg-red-50 px-3 py-2 text-sm text-red-700 dark:bg-red-900/20 dark:text-red-300"
          data-testid="delete-account-error"
        >
          {refusal.message}
        </div>
      )}
    </>
  );
}
