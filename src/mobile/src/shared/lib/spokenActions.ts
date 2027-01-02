import type { AccessibilityActionEvent } from "react-native";

export type SpokenAction = { label: string; onPress: () => void };

/** Actions a screen reader offers for an element, for what a finger reaches inside of it. */
export function spokenActionProps(actions: readonly SpokenAction[]) {
  return {
    accessibilityActions: actions.map(({ label }) => ({ name: label, label })),
    onAccessibilityAction: (event: AccessibilityActionEvent) =>
      actions.find(({ label }) => label === event.nativeEvent.actionName)?.onPress(),
  };
}
