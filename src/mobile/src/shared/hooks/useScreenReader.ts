import { AccessibilityInfo } from "react-native";
import { createValueStore, useStoreValue } from "@shared/lib/valueStore";

const reading = createValueStore(false);

AccessibilityInfo.isScreenReaderEnabled().then(reading.set, () => {});
AccessibilityInfo.addEventListener("screenReaderChanged", reading.set);

/** Whether somebody listens to the app, for work that is for them alone. */
export function useScreenReader(): boolean {
  return useStoreValue(reading);
}
