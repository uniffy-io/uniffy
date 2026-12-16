import { Input } from "@/components/ui/input";
import type { SecondFactorMethod } from "@/features/auth/utils/secondFactor";

const LABEL_CLASS = "mb-1 block text-sm text-muted-foreground";

interface ReauthFieldsProps {
  /** Prefixes the field ids and test ids, so two dialogs never share one. */
  idPrefix: string;
  /** The signed-in account's address; password managers find the saved login through it. */
  email: string;
  secondFactorRequired: boolean;
  password: string;
  onPasswordChange: (password: string) => void;
  code: string;
  onCodeChange: (code: string) => void;
  method: SecondFactorMethod;
  onMethodChange: (method: SecondFactorMethod) => void;
  disabled: boolean;
  autoFocus?: boolean;
}

/** The password and, with two factor authentication on, the code that prove a signed-in user again. */
export function ReauthFields({
  idPrefix,
  email,
  secondFactorRequired,
  password,
  onPasswordChange,
  code,
  onCodeChange,
  method,
  onMethodChange,
  disabled,
  autoFocus = false,
}: ReauthFieldsProps) {
  const totp = method === "totp";

  return (
    <>
      <input type="text" name="username" autoComplete="username" value={email} readOnly hidden />
      <div>
        <label htmlFor={`${idPrefix}-password`} className={LABEL_CLASS}>
          Password
        </label>
        <Input
          id={`${idPrefix}-password`}
          type="password"
          value={password}
          onChange={(event) => onPasswordChange(event.target.value)}
          autoComplete="current-password"
          autoFocus={autoFocus}
          disabled={disabled}
          data-testid={`${idPrefix}-password`}
        />
      </div>

      {secondFactorRequired && (
        <div>
          <label htmlFor={`${idPrefix}-code`} className={LABEL_CLASS}>
            {totp ? "Verification code" : "Recovery code"}
          </label>
          <Input
            id={`${idPrefix}-code`}
            type="text"
            value={code}
            onChange={(event) =>
              onCodeChange(
                totp ? event.target.value.replace(/\D+/g, "").slice(0, 6) : event.target.value,
              )
            }
            placeholder={totp ? "123456" : "xxxx-xxxx-xxxx"}
            autoComplete="one-time-code"
            inputMode={totp ? "numeric" : "text"}
            spellCheck={false}
            className="font-mono"
            disabled={disabled}
            data-testid={`${idPrefix}-code`}
          />
          <button
            type="button"
            onClick={() => onMethodChange(totp ? "recovery_code" : "totp")}
            disabled={disabled}
            className="mt-1 inline-flex min-h-11 items-center text-sm font-medium text-primary hover:underline disabled:opacity-50 sm:min-h-0"
            data-testid={`${idPrefix}-toggle-method`}
          >
            {totp ? "Use a recovery code instead" : "Use your authenticator code"}
          </button>
        </div>
      )}
    </>
  );
}
