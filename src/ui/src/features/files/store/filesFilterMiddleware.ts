import type { Middleware } from "@reduxjs/toolkit";
import { loadFilesFilter, saveFilesFilter } from "@/features/files/store/filesFilterStorage";
import { restoreActiveFilter, type FilesState } from "@/features/files/store/filesSlice";
import {
  isStorageEncryptionReady,
  isStorageEncryptionSupported,
} from "@/shared/crypto/storageEncryption";
import { followSealedValues } from "@/shared/crypto/sealedValues";

/** The Files page loads without the filter when the key takes longer than this. */
const FILTER_WAIT_MS = 1_000;

/** Loads the Files filter saved for the organization the tab enters, and saves what the user picks. */
export const filesFilterMiddleware: Middleware<object, { files: FilesState }> = ({
  dispatch,
  getState,
}) => {
  // One per scope entered. Settled once the user chose or the device answered, so a filter that
  // arrives late never replaces a choice.
  let visit = { settled: false };

  async function restore(): Promise<void> {
    const scope = getState().files.filterScope;
    const current = visit;
    if (!scope || current.settled) return;
    const readable = isStorageEncryptionReady();
    const filter = await loadFilesFilter(scope);
    if (current !== visit || current.settled) return;
    current.settled = readable;
    if (filter || readable || !isStorageEncryptionSupported()) {
      dispatch(restoreActiveFilter({ scope, filter }));
    }
  }

  function enter(): void {
    const current = { settled: false };
    visit = current;
    void restore();
    setTimeout(() => {
      const { filterScope: scope, filterPending } = getState().files;
      if (current !== visit || !scope || !filterPending) return;
      dispatch(restoreActiveFilter({ scope, filter: null }));
    }, FILTER_WAIT_MS);
  }

  followSealedValues({
    onKey: () => void restore(),
    onForget: (covers) => {
      const scope = getState().files.filterScope;
      if (scope && covers(scope)) dispatch(restoreActiveFilter({ scope, filter: null }));
    },
  });

  return (next) => (action) => {
    const before = getState().files;
    const result = next(action);
    const { filterScope, activeFilter } = getState().files;
    if (filterScope !== before.filterScope) {
      enter();
    } else if (
      filterScope &&
      activeFilter !== before.activeFilter &&
      !restoreActiveFilter.match(action)
    ) {
      visit.settled = true;
      void saveFilesFilter(filterScope, activeFilter.criteria ? activeFilter : null);
    }
    return result;
  };
};
