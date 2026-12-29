/** Newest-first lists of what a person opened or picked, held in memory and sealed on the device. */

import {
  followSealedValues,
  readSealedValue,
  sealedScopeKey,
  updateSealedValue,
  type SealedScope,
} from "@/shared/crypto/sealedValues";

interface Entry<T> {
  at: number;
  item: T;
}

interface HeldList<T> {
  scope: SealedScope;
  entries: readonly Entry<T>[];
  items: readonly T[];
  /** The device does not have the entries yet, such as before the key arrives. */
  unsaved: boolean;
}

export interface SealedRecents<T> {
  items(scope: SealedScope): readonly T[];
  record(scope: SealedScope, item: T): Promise<void>;
  /** Reads the device again, where another tab may have recorded since. */
  refresh(scope: SealedScope): Promise<void>;
  forget(covers: (scope: SealedScope) => boolean): void;
  subscribe(listener: () => void): () => void;
}

const NO_ITEMS: readonly never[] = Object.freeze([]);

interface RecentsOptions<T> {
  name: string;
  limit: number;
  idOf: (item: T) => string;
}

export function createSealedRecents<T>({ name, limit, idOf }: RecentsOptions<T>): SealedRecents<T> {
  const lists = new Map<string, HeldList<T>>();
  const listeners = new Set<() => void>();

  function listFor(scope: SealedScope): HeldList<T> {
    const key = sealedScopeKey(scope);
    let list = lists.get(key);
    if (!list) {
      list = { scope, entries: [], items: NO_ITEMS, unsaved: false };
      lists.set(key, list);
    }
    return list;
  }

  /** The newest entry of every item. Entries of one moment keep the order they are given in. */
  function merged(entries: readonly Entry<T>[]): readonly Entry<T>[] {
    const newest = new Map<string, Entry<T>>();
    for (const entry of [...entries].sort((a, b) => b.at - a.at)) {
      const id = idOf(entry.item);
      if (!newest.has(id)) newest.set(id, entry);
    }
    return [...newest.values()].slice(0, limit);
  }

  function hold(list: HeldList<T>, entries: readonly Entry<T>[]): void {
    const unchanged =
      entries.length === list.entries.length &&
      entries.every((entry, index) => entry === list.entries[index]);
    // A list that was forgotten while the device answered must not come back.
    if (unchanged || lists.get(sealedScopeKey(list.scope)) !== list) return;
    list.entries = entries;
    list.items = entries.map((entry) => entry.item);
    for (const listener of listeners) listener();
  }

  async function save(list: HeldList<T>): Promise<void> {
    let written: readonly Entry<T>[] | null = null;
    const stored = await updateSealedValue<readonly Entry<T>[]>(name, list.scope, (current) => {
      if (!list.unsaved) return current;
      written = list.entries;
      return merged([...list.entries, ...(current ?? [])]);
    });
    if (stored === undefined) return;
    if (written === list.entries) list.unsaved = false;
    hold(list, merged([...list.entries, ...(stored ?? [])]));
  }

  async function refresh(scope: SealedScope): Promise<void> {
    const list = listFor(scope);
    if (list.unsaved) return save(list);
    const stored = await readSealedValue<readonly Entry<T>[]>(name, scope);
    hold(list, merged([...list.entries, ...(stored ?? [])]));
  }

  function forget(covers: (scope: SealedScope) => boolean): void {
    for (const [key, list] of lists) if (covers(list.scope)) lists.delete(key);
    for (const listener of listeners) listener();
  }

  followSealedValues({
    onKey: () => {
      for (const list of lists.values()) void refresh(list.scope);
    },
    // The user cleared what the device had. What never got there is still theirs to keep.
    onWipe: (covers) => {
      forget((scope) => covers(scope) && !listFor(scope).unsaved);
      for (const list of lists.values()) void save(list);
    },
    onForget: forget,
  });

  return {
    items: (scope) => lists.get(sealedScopeKey(scope))?.items ?? NO_ITEMS,
    record: (scope, item) => {
      const list = listFor(scope);
      list.unsaved = true;
      hold(list, merged([{ at: Date.now(), item }, ...list.entries]));
      return save(list);
    },
    refresh,
    forget,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
