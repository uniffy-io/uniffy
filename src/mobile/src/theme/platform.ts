import { Platform } from "react-native";

/** Everything but iOS, web included, follows Android. */
export const isIOS = Platform.OS === "ios";

/** Picks the value of the running platform. */
export function perPlatform<Ios, Android>(values: { ios: Ios; android: Android }): Ios | Android {
  return isIOS ? values.ios : values.android;
}
