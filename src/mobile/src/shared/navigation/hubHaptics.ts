import * as Haptics from "expo-haptics";
import { Platform } from "react-native";

const ignore = () => {};

function play(ios: () => Promise<void>, android: Haptics.AndroidHaptics): void {
  if (Platform.OS === "ios") ios().catch(ignore);
  else if (Platform.OS === "android") Haptics.performAndroidHapticsAsync(android).catch(ignore);
}

export function tickHaptic(): void {
  play(() => Haptics.selectionAsync(), Haptics.AndroidHaptics.Segment_Tick);
}

export function holdHaptic(): void {
  play(
    () => Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium),
    Haptics.AndroidHaptics.Long_Press,
  );
}

export function releaseHaptic(): void {
  play(
    () => Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light),
    Haptics.AndroidHaptics.Confirm,
  );
}
