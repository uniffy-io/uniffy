import React, { useState } from "react";
import { EnvelopeSimple, LockKey } from "phosphor-react-native";
import { EmailField, ServerField } from "@features/auth/components/AuthFields";
import { StepIntro } from "@features/auth/components/StepIntro";
import type { SignInFields } from "@features/auth/useSignIn";
import { Button } from "@shared/components/Button";
import { FormNotice } from "@shared/components/FormNotice";

/** Asks for a link that sets a new password. */
export function ResetStep({
  fields,
  onEdit,
  error,
  busy,
  onSend,
  onBack,
}: {
  fields: SignInFields;
  onEdit: (patch: Partial<SignInFields>) => void;
  error: string | null;
  busy: boolean;
  /** Whether a server took the request. */
  onSend: () => Promise<boolean>;
  onBack: () => void;
}) {
  const [sent, setSent] = useState(false);
  const ready = fields.email.trim().length > 0;
  const send = async () => {
    if (!ready || busy) return;
    if (await onSend()) setSent(true);
  };

  if (sent) {
    return (
      <>
        <StepIntro
          icon={EnvelopeSimple}
          title="Check your mail"
          text="If this address has an account, a link to reset the password is on its way. Open it on this device or in a browser."
        />
        <Button full label="Back to sign in" onPress={onBack} />
      </>
    );
  }

  return (
    <>
      <StepIntro
        icon={LockKey}
        title="Reset password"
        text="Enter your email address and we send you a link."
      />
      {error ? <FormNotice>{error}</FormNotice> : null}
      <EmailField
        value={fields.email}
        onChange={(email) => onEdit({ email })}
        returnKeyType="send"
        onSubmitEditing={() => void send()}
      />
      <ServerField value={fields.server} onChange={(server) => onEdit({ server })} />
      <Button
        full
        label="Send reset link"
        onPress={() => void send()}
        disabled={!ready}
        busy={busy}
      />
      <Button kind="plain" label="Back to sign in" onPress={onBack} />
    </>
  );
}
