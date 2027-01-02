import React, { useState } from "react";
import { View } from "react-native";
import { ShieldCheck } from "phosphor-react-native";
import { ACCOUNT_RESTORED } from "@features/auth/accountRestore";
import {
  OTHER_METHOD_LABEL,
  SecondFactorField,
  otherMethod,
  secondFactorComplete,
} from "@features/auth/components/SecondFactorField";
import { StepIntro } from "@features/auth/components/StepIntro";
import type { SecondFactor } from "@features/auth/useSignIn";
import { Button } from "@shared/components/Button";
import { FormNotice } from "@shared/components/FormNotice";

/** The password was right, and the account also wants a code. */
export function MfaStep({
  methods,
  restored,
  error,
  busy,
  onVerify,
  onEdit,
  onBack,
}: {
  methods: string[];
  /** This sign-in follows the restore of an account that was scheduled for deletion. */
  restored: boolean;
  error: string | null;
  busy: boolean;
  onVerify: (secondFactor: SecondFactor) => void;
  onEdit: () => void;
  onBack: () => void;
}) {
  const [factor, setFactor] = useState<SecondFactor>({
    code: "",
    method: methods.includes("totp") ? "totp" : "recovery_code",
  });
  const ready = secondFactorComplete(factor);
  const verify = () => {
    if (ready && !busy) onVerify({ ...factor, code: factor.code.trim() });
  };

  return (
    <>
      <StepIntro
        icon={ShieldCheck}
        title="Two-factor authentication"
        text={
          factor.method === "totp"
            ? "Enter the code from your authenticator app."
            : "Enter one of your recovery codes."
        }
      />
      {restored ? (
        <FormNotice tone="info">{`${ACCOUNT_RESTORED} Enter a new code to sign in.`}</FormNotice>
      ) : null}
      {error ? <FormNotice>{error}</FormNotice> : null}
      <SecondFactorField
        value={factor}
        onChangeCode={(code) => setFactor((current) => ({ ...current, code }))}
        onSubmit={verify}
        autoFocus
      />
      <Button full label="Verify" onPress={verify} disabled={!ready} busy={busy} />
      <View>
        {methods.includes("recovery_code") ? (
          <Button
            kind="plain"
            label={OTHER_METHOD_LABEL[factor.method]}
            onPress={() => {
              setFactor(otherMethod(factor.method));
              onEdit();
            }}
          />
        ) : null}
        <Button kind="plain" label="Back to sign in" onPress={onBack} />
      </View>
    </>
  );
}
