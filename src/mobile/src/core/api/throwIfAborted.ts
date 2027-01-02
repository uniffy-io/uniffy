/** The `AbortSignal` of React Native has no method for this, while browsers and tests have one. */
export function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted) throw new Error("The read was called off");
}
