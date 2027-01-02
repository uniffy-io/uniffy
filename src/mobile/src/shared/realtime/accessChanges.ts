const listeners = new Set<() => void>();

/** Runs when the server tells that somebody may see more or less than before. */
export function onAccessMoved(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function accessMoved(): void {
  for (const listener of listeners) listener();
}
