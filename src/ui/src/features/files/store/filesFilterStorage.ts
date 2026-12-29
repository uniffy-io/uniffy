/** The filter each user left active in each organization. It names tags and owners, so it is sealed. */

import type { FilesState } from "@/features/files/store/filesSlice";
import {
  deleteSealedValue,
  followSealedValues,
  readSealedValue,
  sealedScopeKey,
  writeSealedValue,
  type SealedScope,
} from "@/shared/crypto/sealedValues";

type ActiveFilesFilter = FilesState["activeFilter"];

const NAME = "files-filter";

interface UnsavedFilter {
  scope: SealedScope;
  /** Null when the user cleared the filter. */
  filter: ActiveFilesFilter | null;
}

/** Choices the device does not have yet: the key is still on its way, or there is no Web Crypto. */
const unsaved = new Map<string, UnsavedFilter>();

async function store(choice: UnsavedFilter): Promise<void> {
  const { scope, filter } = choice;
  const stored = filter
    ? await writeSealedValue(NAME, scope, filter)
    : await deleteSealedValue(NAME, scope);
  const key = sealedScopeKey(scope);
  if (stored && unsaved.get(key) === choice) unsaved.delete(key);
}

function forgetUnsaved(covers: (scope: SealedScope) => boolean): void {
  for (const [key, { scope }] of unsaved) if (covers(scope)) unsaved.delete(key);
}

followSealedValues({
  onKey: () => {
    for (const choice of unsaved.values()) void store(choice);
  },
  onForget: forgetUnsaved,
});

export function saveFilesFilter(
  scope: SealedScope,
  filter: ActiveFilesFilter | null,
): Promise<void> {
  const choice = { scope, filter };
  unsaved.set(sealedScopeKey(scope), choice);
  return store(choice);
}

export async function loadFilesFilter(scope: SealedScope): Promise<ActiveFilesFilter | null> {
  const choice = unsaved.get(sealedScopeKey(scope));
  if (choice) return choice.filter;
  const stored = await readSealedValue<Partial<ActiveFilesFilter>>(NAME, scope);
  if (!stored?.criteria || typeof stored.criteria !== "object") return null;
  return {
    id: typeof stored.id === "string" ? stored.id : null,
    name: typeof stored.name === "string" ? stored.name : null,
    criteria: stored.criteria,
  };
}

/** Drops this tab's unsaved choices of a user; `clearSealedValues` covers the device. */
export function clearStoredFilesFilters(userId: string): void {
  forgetUnsaved((scope) => scope.userId === userId);
}
