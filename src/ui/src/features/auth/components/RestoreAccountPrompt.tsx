import { useState } from "react";
import { AuthCodeInput } from "@/features/auth/components/AuthCodeInput";
import { AuthShell } from "@/features/auth/components/AuthShell";
import type { RestoreSecondFactor } from "@/features/auth/store/signInThunks";
import { formatDateTimeWithZone } from "@/shared/utils/dateFormatting";

interface RestoreAccountPromptProps {
  /** ISO time of the erasure, or null when the server named none. */
  scheduledFor: string | null;
  /** Deleting the account asked for a code, so restoring it does too. */
  secondFactorRequired: boolean;
  paidPlanEnded: boolean;
  restoring: boolean;
  /** Why the last code was refused; the prompt stays open for another try. */
  codeError: string | null;
  onRestore: (secondFactor?: RestoreSecondFactor) => void;
  onKeepScheduled: () => void;
}

/** Shown in place of the sign-in form when the password was right but the account awaits erasure. */
export function RestoreAccountPrompt({
  scheduledFor,
  secondFactorRequired,
  paidPlanEnded,
  restoring,
  codeError,
  onRestore,
  onKeepScheduled,
}: RestoreAccountPromptProps) {
  const [code, setCode] = useState("");
  const [method, setMethod] = useState<RestoreSecondFactor["method"]>("totp");
  const title = scheduledFor
    ? `This account is scheduled for deletion on ${formatDateTimeWithZone(scheduledFor)}`
    : "This account is scheduled for deletion";
  const usingRecoveryCode = method === "recovery_code";
  const canRestore = !restoring && (!secondFactorRequired || code.trim().length > 0);

  const restore = (event: React.FormEvent) => {
    event.preventDefault();
    if (!canRestore) return;
    onRestore(secondFactorRequired ? { code: code.trim(), method } : undefined);
  };

  return (
    <AuthShell>
      <div
        className="mb-6 opacity-0"
        style={{ animation: "auth-slide-up 0.5s ease-out 0.1s forwards" }}
        data-testid="auth-restore-prompt"
      >
        <h2 className="text-xl font-semibold tracking-tight text-foreground">{title}</h2>
        <p className="mt-1.5 text-sm font-medium text-muted-foreground">
          Restore it to keep your account and sign in. If you leave it scheduled, it is erased on
          that date.
        </p>
        {paidPlanEnded && (
          <p
            className="mt-3 text-sm text-muted-foreground"
            data-testid="auth-restore-paid-plan-ended"
          >
            A paid plan ended when the deletion was requested. Restoring brings the organization
            back, but not its plan. You can choose a plan again after you sign in.
          </p>
        )}
      </div>

      <form
        onSubmit={restore}
        className="space-y-3 opacity-0"
        style={{ animation: "auth-slide-up 0.5s ease-out 0.25s forwards" }}
      >
        {secondFactorRequired && (
          <div className="space-y-2">
            <label
              htmlFor="restore-second-factor"
              className="block text-sm font-medium text-muted-foreground"
            >
              {usingRecoveryCode ? "Recovery code" : "Verification code"}
            </label>
            <AuthCodeInput
              id="restore-second-factor"
              method={method}
              value={code}
              onChange={setCode}
              disabled={restoring}
              autoFocus
              data-testid="auth-input-restore-second-factor"
            />
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-xs text-muted-foreground">
                Signing in afterwards asks for a new code.
              </p>
              <button
                type="button"
                onClick={() => {
                  setMethod(usingRecoveryCode ? "totp" : "recovery_code");
                  setCode("");
                }}
                disabled={restoring}
                className="focus-ring rounded-sm text-xs font-medium text-primary hover:underline disabled:opacity-50"
              >
                {usingRecoveryCode ? "Use an authenticator code" : "Use a recovery code instead"}
              </button>
            </div>
            {codeError && (
              <p className="text-sm text-destructive" role="alert">
                {codeError}
              </p>
            )}
          </div>
        )}
        <button
          type="submit"
          disabled={!canRestore}
          className="auth-btn h-11 w-full cursor-pointer rounded-lg text-sm font-semibold tracking-wide transition-colors duration-200"
          data-testid="auth-restore-account"
          data-loading={restoring ? "true" : "false"}
        >
          {restoring ? "Restoring..." : "Restore account"}
        </button>
        <button
          type="button"
          onClick={onKeepScheduled}
          disabled={restoring}
          className="h-11 w-full cursor-pointer rounded-lg border border-border text-sm font-medium text-foreground transition-colors duration-200 hover:border-border-strong disabled:cursor-not-allowed disabled:opacity-50"
          data-testid="auth-keep-scheduled"
        >
          Keep it scheduled
        </button>
      </form>
    </AuthShell>
  );
}
