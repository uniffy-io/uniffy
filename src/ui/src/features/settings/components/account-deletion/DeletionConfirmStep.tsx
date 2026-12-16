import { Input } from "@/components/ui/input";
import { ReauthFields } from "@/features/auth/components/ReauthFields";
import type { SecondFactorMethod } from "@/features/auth/utils/secondFactor";
import type { DeletionConfirmation } from "@/features/settings/utils/accountDeletion";

const LABEL_CLASS = "mb-1 block text-sm text-muted-foreground";

interface DeletionConfirmStepProps {
  email: string;
  secondFactorRequired: boolean;
  confirmation: DeletionConfirmation;
  onChange: (changes: Partial<DeletionConfirmation>) => void;
  method: SecondFactorMethod;
  onMethodChange: (method: SecondFactorMethod) => void;
  error: string | null;
  disabled: boolean;
}

export function DeletionConfirmStep({
  email,
  secondFactorRequired,
  confirmation,
  onChange,
  method,
  onMethodChange,
  error,
  disabled,
}: DeletionConfirmStepProps) {
  return (
    <>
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

      {error && (
        <div
          role="alert"
          className="rounded-md border border-red-500/40 bg-red-50 px-3 py-2 text-sm text-red-700 dark:bg-red-900/20 dark:text-red-300"
          data-testid="delete-account-error"
        >
          {error}
        </div>
      )}
    </>
  );
}
