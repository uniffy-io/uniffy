import React, { useState } from "react";
import type { StyleProp, ViewStyle } from "react-native";
import { AppText } from "@shared/components/AppText";
import { TextField } from "@shared/components/TextField";

/**
 * A whole number from 1 to `max`. It may be empty while someone types, and goes back to its last
 * value then, unless `onClear` gives the empty field a meaning.
 */
export function NumberField({
  label,
  unit,
  value,
  max,
  onChange,
  onClear,
  placeholder,
  style,
}: {
  label: string;
  unit: string;
  value: number | null;
  max: number;
  onChange: (next: number) => void;
  onClear?: () => void;
  placeholder?: string;
  style?: StyleProp<ViewStyle>;
}) {
  const [text, setText] = useState<string | null>(null);
  return (
    <TextField
      label={label}
      value={text ?? (value === null ? "" : String(value))}
      onChangeText={(typed) => {
        const digits = typed.replace(/\D/g, "").slice(0, String(max).length);
        const next = Math.min(max, Number(digits));
        setText(digits && String(next));
        if (next >= 1) onChange(next);
        else if (!digits) onClear?.();
      }}
      onBlur={() => setText(null)}
      placeholder={placeholder}
      keyboardType="number-pad"
      returnKeyType="done"
      selectTextOnFocus
      trailing={<AppText tone="secondary">{unit}</AppText>}
      style={style}
    />
  );
}
