import { useState } from "react";

/**
 * The item a sheet is about. It outlives the open state, so the sheet keeps its content while it
 * slides away.
 */
export function useSheetTarget<Target>() {
  const [target, setTarget] = useState<Target | null>(null);
  const [visible, setVisible] = useState(false);
  return {
    target,
    visible,
    open: (next: Target) => {
      setTarget(next);
      setVisible(true);
    },
    close: () => setVisible(false),
  };
}
