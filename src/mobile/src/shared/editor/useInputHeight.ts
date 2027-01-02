import { useCallback, useState } from "react";
import { useWindowDimensions } from "react-native";
import type { TextStyle } from "react-native";
import { EDITOR_TEXT } from "@shared/editor/editorText";
import { LONG_TEXT } from "@shared/editor/looks";
import { isIOS } from "@theme/platform";

/** Rows below the text, for lines that are written before the next render. */
const ROOM = 4;

type Known = { height: number; width: number; fontScale: number };

/**
 * The height of the input of a long text, as Android tells it. Without one, React Native measures
 * the whole text for each key and for each render, and the next key waits for that.
 */
export function useInputHeight(letters: number): {
  style: TextStyle | null;
  onContentHeight: ((height: number) => void) | undefined;
} {
  const { width, fontScale } = useWindowDimensions();
  const [known, setKnown] = useState<Known | null>(null);
  const isLong = !isIOS && letters > LONG_TEXT;
  const onContentHeight = useCallback(
    (height: number) => setKnown({ height, width, fontScale }),
    [width, fontScale],
  );
  const fits = known?.width === width && known.fontScale === fontScale;
  return {
    style:
      isLong && fits ? { height: known.height + EDITOR_TEXT.lineHeight * fontScale * ROOM } : null,
    onContentHeight: isLong ? onContentHeight : undefined,
  };
}
