import React from "react";
import type { TextInput, TextInputProps } from "react-native";
import { TextField } from "@shared/components/TextField";

type FieldProps = {
  value: string;
  onChange: (value: string) => void;
  ref?: React.Ref<TextInput>;
} & Pick<TextInputProps, "returnKeyType" | "submitBehavior" | "onSubmitEditing">;

export function EmailField({ onChange, ...input }: FieldProps) {
  return (
    <TextField
      {...input}
      label="Email"
      placeholder="you@example.com"
      onChangeText={onChange}
      keyboardType="email-address"
      autoCapitalize="none"
      autoCorrect={false}
      autoComplete="email"
      textContentType="username"
    />
  );
}

export function ServerField({ onChange, ...input }: FieldProps) {
  return (
    <TextField
      {...input}
      label="Server"
      help="Change it only if your team runs its own server."
      onChangeText={onChange}
      keyboardType="url"
      autoCapitalize="none"
      autoCorrect={false}
      autoComplete="off"
    />
  );
}
