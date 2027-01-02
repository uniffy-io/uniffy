import React from "react";
import type { SecondFactor } from "@features/auth/useSignIn";
import { TextField } from "@shared/components/TextField";
import type { TextFieldProps } from "@shared/components/TextField";

const MIN_LENGTH = { totp: 6, recovery_code: 8 };
// Some apps copy the code with a space in it.
const TOTP_MAX_LENGTH = 8;

export function secondFactorComplete({ code, method }: SecondFactor): boolean {
  return code.trim().length >= MIN_LENGTH[method];
}

export const OTHER_METHOD_LABEL = {
  totp: "Use a recovery code instead",
  recovery_code: "Use an authenticator code instead",
};

export function otherMethod(method: SecondFactor["method"]): SecondFactor {
  return { code: "", method: method === "totp" ? "recovery_code" : "totp" };
}

/** The code of the second factor, wherever the app asks for one. */
export function SecondFactorField({
  value,
  onChangeCode,
  onSubmit,
  ...field
}: {
  value: SecondFactor;
  onChangeCode: (code: string) => void;
  onSubmit?: () => void;
} & Pick<TextFieldProps, "help" | "error" | "autoFocus" | "editable">) {
  const totp = value.method === "totp";
  return (
    <TextField
      {...field}
      // The keyboard of a field that is already open does not change on Android.
      key={value.method}
      label={totp ? "Authenticator code" : "Recovery code"}
      placeholder={totp ? "6 digits" : "xxxx-xxxx-xxxx"}
      value={value.code}
      onChangeText={onChangeCode}
      keyboardType={totp ? "number-pad" : "default"}
      autoCapitalize="none"
      autoCorrect={false}
      autoComplete={totp ? "one-time-code" : "off"}
      textContentType={totp ? "oneTimeCode" : "none"}
      maxLength={totp ? TOTP_MAX_LENGTH : undefined}
      returnKeyType="done"
      onSubmitEditing={onSubmit}
    />
  );
}
