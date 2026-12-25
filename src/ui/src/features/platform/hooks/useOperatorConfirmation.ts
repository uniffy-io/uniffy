import { useCallback, useEffect, useState } from "react";
import { useAppSelector } from "@/app/hooks";
import type { ReauthFieldsProps } from "@/features/auth/components/ReauthFields";
import { reauthRefusal } from "@/features/auth/utils/reauthRefusal";
import type { SecondFactorMethod } from "@/features/auth/utils/secondFactor";
import { mfaClient } from "@/features/mfa/api/mfaApi";
import type { OperatorConfirmation } from "@/features/platform/utils/userActions";

export interface OperatorConfirmationControls {
  confirmation: OperatorConfirmation;
  /** Everything `ReauthFields` needs that does not depend on the dialog. */
  fields: Omit<ReauthFieldsProps, "idPrefix" | "disabled" | "autoFocus">;
  error: string | null;
  showError: (message: string | null) => void;
  /** Drops what was typed, for a choice that no longer needs it. */
  clear: () => void;
  /**
   * True when the refusal was about the password or code and is shown, or the session ended. The
   * server spends the code before it looks at the rest, so any refusal empties that field.
   */
  takeRefusal: (error: unknown) => boolean;
}

/** The password and code an operator types again for a change nobody can take back. */
export function useOperatorConfirmation(): OperatorConfirmationControls {
  const email = useAppSelector((state) => state.auth.user?.email ?? "");
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [method, setMethod] = useState<SecondFactorMethod>("totp");
  const [secondFactorRequired, setSecondFactorRequired] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    // Only saves a refused first attempt: the server asks for the code either way.
    mfaClient.getMfaStatus({}).then(
      (status) => {
        if (!cancelled && status.enabled) setSecondFactorRequired(true);
      },
      () => undefined,
    );
    return () => {
      cancelled = true;
    };
  }, []);

  const clear = useCallback(() => {
    setPassword("");
    setCode("");
    setError(null);
  }, []);

  const takeRefusal = (refused: unknown): boolean => {
    setCode("");
    const refusal = reauthRefusal(refused, { secondFactorRequired });
    if (!refusal) return false;
    if (refusal.kind === "second-factor-required") setSecondFactorRequired(true);
    setError(refusal.message);
    return true;
  };

  return {
    confirmation: { password, code, method, secondFactorRequired },
    fields: {
      email,
      secondFactorRequired,
      password,
      onPasswordChange: setPassword,
      code,
      onCodeChange: setCode,
      method,
      onMethodChange: (next) => {
        setMethod(next);
        setCode("");
        setError(null);
      },
    },
    error,
    showError: setError,
    clear,
    takeRefusal,
  };
}
