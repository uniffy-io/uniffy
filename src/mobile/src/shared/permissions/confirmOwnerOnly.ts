import { confirmDestructive } from "@shared/lib/confirmDestructive";

/** Asked wherever an item with added people goes back to its owner alone. */
export function confirmOwnerOnly(onConfirm: () => void): void {
  confirmDestructive({
    title: "Remove everyone else",
    message: "Only the owner can open it then. Everyone who was added loses access.",
    confirmLabel: "Remove",
    onConfirm,
  });
}
