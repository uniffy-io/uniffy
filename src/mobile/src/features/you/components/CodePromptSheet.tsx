import React, { useState } from "react";
import { StyleSheet, View } from "react-native";
import { authErrorMessage } from "@features/auth/authError";
import {
  SecondFactorField,
  secondFactorComplete,
} from "@features/auth/components/SecondFactorField";
import { BottomSheet } from "@shared/components/BottomSheet";
import { Button } from "@shared/components/Button";
import { SheetHeader } from "@shared/components/SheetHeader";
import { GUTTER, SPACE } from "@theme/tokens";

/** Asks for the current code before the second factor of the account changes. */
export function CodePromptSheet({
  visible,
  title,
  text,
  actionLabel,
  danger = false,
  result,
  onSubmit,
  onClose,
}: {
  visible: boolean;
  title: string;
  text: string;
  actionLabel: string;
  danger?: boolean;
  /** Takes the place of the question, for an answer that is shown only once. */
  result?: React.ReactNode;
  /** A rejection is shown under the field, and the sheet stays open. */
  onSubmit: (code: string) => Promise<void>;
  onClose: () => void;
}) {
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const ready = secondFactorComplete({ code, method: "totp" });

  const close = () => {
    setCode("");
    setError(null);
    onClose();
  };

  const submit = async () => {
    if (!ready || busy) return;
    setBusy(true);
    setError(null);
    try {
      await onSubmit(code.trim());
      setCode("");
    } catch (err) {
      setError(authErrorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <BottomSheet visible={visible} onClose={close}>
      {result ?? (
        <>
          <SheetHeader title={title} />
          <View style={styles.body}>
            <SecondFactorField
              value={{ code, method: "totp" }}
              help={text}
              onChangeCode={(next) => {
                setCode(next);
                setError(null);
              }}
              autoFocus
              error={error}
              onSubmit={() => void submit()}
            />
            <Button
              full
              kind={danger ? "danger" : "primary"}
              label={actionLabel}
              disabled={!ready}
              busy={busy}
              onPress={() => void submit()}
            />
          </View>
        </>
      )}
    </BottomSheet>
  );
}

const styles = StyleSheet.create({
  body: { gap: SPACE.lg, paddingHorizontal: GUTTER, paddingBottom: SPACE.sm },
});
