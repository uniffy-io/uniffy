import { Alert } from "react-native";

/**
 * Native confirmation for anything that destroys data. Cancel is the default
 * button so a mis-tap on the action sheet behind it cannot delete.
 * Android shows no red button, so for what does not go to the trash the label says what is lost.
 */
export function confirmDestructive({
  title,
  message,
  confirmLabel = "Delete",
  onConfirm,
  instead,
}: {
  title: string;
  message?: string;
  confirmLabel?: string;
  onConfirm: () => void;
  /** A way that keeps the data. Android has room for three buttons. */
  instead?: { label: string; onPress: () => void };
}) {
  Alert.alert(title, message, [
    { text: "Cancel", style: "cancel" },
    ...(instead ? [{ text: instead.label, onPress: instead.onPress }] : []),
    { text: confirmLabel, style: "destructive", onPress: onConfirm },
  ]);
}
