import { forwardRef, useState } from "react";
import { BRAND_ACCENT, BRAND_ACCENT_RING } from "@/features/auth/constants";
import {
  normalizeSecondFactorCode,
  TOTP_CODE_LENGTH,
  type SecondFactorMethod,
} from "@/features/auth/utils/secondFactor";

interface AuthCodeInputProps {
  id?: string;
  method: SecondFactorMethod;
  value: string;
  onChange: (code: string) => void;
  disabled?: boolean;
  autoFocus?: boolean;
  "aria-label"?: string;
  "data-testid"?: string;
}

/** The second factor field of the sign-in screens, shared by every step that asks for a code. */
export const AuthCodeInput = forwardRef<HTMLInputElement, AuthCodeInputProps>(
  function AuthCodeInput(
    {
      id,
      method,
      value,
      onChange,
      disabled,
      autoFocus,
      "aria-label": ariaLabel,
      "data-testid": testId,
    },
    ref,
  ) {
    const [focused, setFocused] = useState(false);
    const totp = method === "totp";

    return (
      <input
        ref={ref}
        id={id}
        type="text"
        value={value}
        onChange={(event) => onChange(normalizeSecondFactorCode(event.target.value, method))}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        placeholder={totp ? "123 456" : "xxxx-xxxx-xxxx"}
        autoComplete="one-time-code"
        inputMode={totp ? "numeric" : "text"}
        pattern={totp ? `[0-9]{${TOTP_CODE_LENGTH}}` : undefined}
        maxLength={totp ? TOTP_CODE_LENGTH : undefined}
        spellCheck={false}
        required
        disabled={disabled}
        autoFocus={autoFocus}
        aria-label={ariaLabel}
        className={`
          w-full rounded-lg border bg-background outline-none
          text-foreground transition-all duration-200
          px-4 py-3.5
          ${
            totp
              ? "text-center font-mono text-2xl tracking-[0.5em] placeholder:tracking-[0.5em] placeholder:text-subtle-foreground"
              : "font-mono text-sm tracking-widest placeholder:text-subtle-foreground"
          }
          ${disabled ? "cursor-not-allowed opacity-60" : ""}
          ${!focused ? "border-border hover:border-border-strong" : ""}
        `}
        style={
          focused
            ? {
                borderColor: BRAND_ACCENT,
                boxShadow: `0 0 0 2px ${BRAND_ACCENT_RING}, 0 1px 2px 0 rgba(0,0,0,0.05)`,
              }
            : undefined
        }
        data-testid={testId}
      />
    );
  },
);
