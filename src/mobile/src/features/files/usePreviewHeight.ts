import { useWindowDimensions } from "react-native";

export const MIN_PREVIEW_HEIGHT = 200;
// The name and the actions stay in sight under a tall picture.
const MAX_WINDOW_SHARE = 0.6;

/** Height of a preview across the whole window, for a width by height ratio. */
export function usePreviewHeight(ratio: number): number {
  const { width, height } = useWindowDimensions();
  const wanted = Math.max(MIN_PREVIEW_HEIGHT, width / ratio);
  return Math.round(Math.min(height * MAX_WINDOW_SHARE, wanted));
}
