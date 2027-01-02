import { useState } from "react";

/**
 * Text of a field whose owner sits in another part of the tree and answers one render later. In
 * between, a native field would be set back to its older text and lose the caret.
 */
export function useFieldText(value: string, onChangeText: (text: string) => void) {
  const [text, setText] = useState(value);
  const [given, setGiven] = useState(value);
  if (value !== given) {
    setGiven(value);
    setText(value);
  }
  return {
    value: text,
    onChangeText: (next: string) => {
      setText(next);
      onChangeText(next);
    },
  };
}
