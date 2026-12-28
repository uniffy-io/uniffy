/** The projects on screen in this tab. Only these are kept current. */

const syncs = new Map<string, Set<() => void>>();

export function registerOpenProject(projectId: string, sync: () => void): () => void {
  const registered = syncs.get(projectId) ?? new Set();
  registered.add(sync);
  syncs.set(projectId, registered);
  return () => {
    registered.delete(sync);
    if (registered.size === 0 && syncs.get(projectId) === registered) syncs.delete(projectId);
  };
}

export function isProjectOpen(projectId: string): boolean {
  return syncs.has(projectId);
}

/** For a write that changed tasks without returning them; it need not wait for its own event. */
export function syncOpenProject(projectId: string): void {
  for (const sync of syncs.get(projectId) ?? []) sync();
}
