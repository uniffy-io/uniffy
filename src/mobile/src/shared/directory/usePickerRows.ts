import { useCallback, useState } from "react";
import type { DirectorySubject } from "@shared/directory/directorySerializer";
import {
  orderPickerRows,
  type PickerPinnedRow,
  type PickerRows,
} from "@shared/directory/pickerRows";
import { useDirectory } from "@shared/directory/useDirectory";
import { usePeoplePicker } from "@shared/directory/usePeoplePicker";

const NO_PINNED: PickerPinnedRow[] = [];

/** The rows of a multi-select over people. Whoever was picked stays listed when the search changes. */
export function usePickerRows({
  query,
  selectedIds,
  enabled,
  pinned = NO_PINNED,
  notSuggested,
}: {
  query: string;
  selectedIds: string[];
  enabled: boolean;
  pinned?: PickerPinnedRow[];
  /** People who need no suggestion, such as those already added. A search still finds them. */
  notSuggested?: readonly string[];
}): {
  rows: PickerRows;
  isLoading: boolean;
  failed: boolean;
  retry: () => unknown;
  searching: boolean;
  notePick: (subject: DirectorySubject) => void;
} {
  // People picked from a search may sit beyond the cached directory page; remember them.
  const [picked, setPicked] = useState<Map<string, DirectorySubject>>(() => new Map());
  const { byId } = useDirectory(selectedIds);
  const { results, isLoading, failed, retry, searching, recordPick } = usePeoplePicker({
    query,
    includeGroups: false,
    enabled,
    notSuggested,
  });

  const rows = orderPickerRows({
    selectedIds,
    resolveSelected: (id) => picked.get(id) ?? byId.get(id),
    results,
    pinned,
    searching,
  });

  const notePick = useCallback(
    (subject: DirectorySubject) => {
      setPicked((prev) => new Map(prev).set(subject.id, subject));
      if (subject.kind === "USER") recordPick(subject.id);
    },
    [recordPick],
  );

  return { rows, isLoading, failed, retry, searching, notePick };
}
