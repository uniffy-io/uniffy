import { useState } from "react";

/** The action of a button, and whether the promise it returned is still open. */
export function usePending(action: (() => unknown) | undefined): [() => void, boolean] {
  const [pending, setPending] = useState(false);
  const run = () => {
    const result = action?.();
    if (!result) return;
    const done = () => setPending(false);
    setPending(true);
    Promise.resolve(result).then(done, done);
  };
  return [run, pending];
}
