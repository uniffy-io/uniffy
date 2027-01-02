import { Alert } from "react-native";
import { onlineManager } from "@tanstack/react-query";
import { OFFLINE_MESSAGE } from "@core/api/offline";
import { userFacingError } from "@shared/lib/userFacingError";

/** The `onError` of a mutation whose screen shows nothing when it fails. */
export function alertFailure(title: string, fallback: string): (error: unknown) => void {
  return (error) => Alert.alert(title, userFacingError(error, fallback));
}

/**
 * For a field or sheet that empties or closes at the press, before the answer. Without a network it
 * stays as it is, and the person is told.
 */
export function tellIfOffline(title: string): boolean {
  if (onlineManager.isOnline()) return false;
  Alert.alert(title, OFFLINE_MESSAGE);
  return true;
}

/**
 * Sends something the screen no longer holds, so a failure offers to send it again. It reports
 * from the promise, since a callback given to `mutate` is dropped when the screen closes.
 */
export function sendOrRetry(
  send: () => Promise<unknown>,
  title: string,
  fallback: string,
  onGiveUp?: () => void,
): void {
  send().catch((error: unknown) =>
    Alert.alert(title, userFacingError(error, fallback), [
      { text: "Cancel", style: "cancel", onPress: onGiveUp },
      { text: "Try again", onPress: () => sendOrRetry(send, title, fallback, onGiveUp) },
    ]),
  );
}
