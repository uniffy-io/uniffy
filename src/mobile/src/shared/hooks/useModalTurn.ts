import { createContext, useContext, useEffect, useState } from "react";
import { createModalOrder } from "@shared/lib/modalOrder";
import type { ModalSlot } from "@shared/lib/modalOrder";
import { useStoreValue } from "@shared/lib/valueStore";
import { isIOS } from "@theme/platform";

export const modals = createModalOrder({ onePerLevel: isIOS });

/** The modal around. Provided inside of every modal that can hold another one. */
export const ModalLevelContext = createContext<ModalSlot | null>(null);

/** A dialog of the system that opens over a closing modal is taken away with it on iOS. */
export function modalsSettled(): Promise<void> {
  return new Promise((resolve) => modals.whenSettled(resolve));
}

// Only for a modal that unmounts while it is open. One that closes gives a signal.
const REMOVAL_MS = 100;
export const FADE_REMOVAL_MS = 450;

/**
 * Turn of a React Native `Modal`. Render it while `stage` is not `hidden`, spread `modalProps` on it
 * and call `slot.contentLeft` once the content has moved out in the stage `leaving`.
 */
export function useModalTurn(wanted: boolean, removalMs = REMOVAL_MS) {
  const level = useContext(ModalLevelContext);
  const [slot] = useState(() => modals.createSlot(level, removalMs));
  const stage = useStoreValue(slot.stage);
  useEffect(() => slot.want(wanted), [slot, wanted]);
  useEffect(() => slot.unmounted, [slot]);
  return {
    slot,
    stage,
    // The modal stays rendered until `onDismiss`, which React Native does not send for an unmounted one.
    modalProps: { visible: stage !== "dismissing", onDismiss: slot.dismissed },
  };
}
