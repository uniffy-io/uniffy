import React, { useState } from "react";
import { View } from "react-native";
import { ClockCounterClockwise } from "phosphor-react-native";
import {
  FRESH_CODE_NOTE,
  PAID_PLAN_ENDED_NOTE,
  pendingDeletionMessage,
  type PendingDeletion,
} from "@features/auth/accountRestore";
import {
  OTHER_METHOD_LABEL,
  SecondFactorField,
  otherMethod,
} from "@features/auth/components/SecondFactorField";
import { StepIntro } from "@features/auth/components/StepIntro";
import type { SecondFactor } from "@features/auth/useSignIn";
import { Button } from "@shared/components/Button";
import { FormNotice } from "@shared/components/FormNotice";

/** The account waits for its deletion. It can be kept, or left to that. */
export function RestoreStep({
  deletion,
  error,
  busy,
  onRestore,
  onEdit,
  onKeep,
}: {
  deletion: PendingDeletion;
  error: string | null;
  busy: boolean;
  onRestore: (secondFactor?: SecondFactor) => void;
  onEdit: () => void;
  onKeep: () => void;
}) {
  const [factor, setFactor] = useState<SecondFactor>({ code: "", method: "totp" });
  const { secondFactorRequired } = deletion;
  const ready = !secondFactorRequired || factor.code.trim().length > 0;
  const restore = () => {
    if (!ready || busy) return;
    onRestore(secondFactorRequired ? { ...factor, code: factor.code.trim() } : undefined);
  };

  return (
    <>
      <StepIntro
        icon={ClockCounterClockwise}
        title={pendingDeletionMessage(deletion.scheduledFor)}
        text="Restore it to keep your account and sign in. If you keep it scheduled, it will be erased."
      />
      {deletion.paidPlanEnded ? <FormNotice tone="info">{PAID_PLAN_ENDED_NOTE}</FormNotice> : null}
      {error ? <FormNotice>{error}</FormNotice> : null}
      {secondFactorRequired ? (
        <SecondFactorField
          value={factor}
          onChangeCode={(code) => setFactor((current) => ({ ...current, code }))}
          onSubmit={restore}
          help={FRESH_CODE_NOTE}
        />
      ) : null}
      <Button full label="Restore account" onPress={restore} disabled={!ready} busy={busy} />
      <View>
        {secondFactorRequired ? (
          <Button
            kind="plain"
            label={OTHER_METHOD_LABEL[factor.method]}
            onPress={() => {
              setFactor(otherMethod(factor.method));
              onEdit();
            }}
            disabled={busy}
          />
        ) : null}
        <Button kind="plain" label="Keep it scheduled" onPress={onKeep} disabled={busy} />
      </View>
    </>
  );
}
