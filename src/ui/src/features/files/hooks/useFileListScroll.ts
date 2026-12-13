import { useCallback, useEffect, useRef, useState } from "react";
import type { ListRange } from "react-virtuoso";
import { useAppDispatch } from "@/app/hooks";
import { fileOfItem, itemOfFile, type FilesItemLayout } from "@/features/files/utils/filesViewRows";
import { setFileListScrollIndex } from "@/features/files/store/filesSlice";
import { restoredScrollIndex, type FileList } from "@/features/files/store/fileLists";

/**
 * Opens a list's scroller at the file it showed when it was last left and stores that file again
 * when the scroller goes away. The live position stays in a ref, so scrolling never dispatches.
 * The caller keys the scroller by `listKey`, which makes a list change an unmount.
 */
export function useFileListScroll(
  listKey: string,
  list: FileList | undefined,
  layout: FilesItemLayout,
) {
  const dispatch = useAppDispatch();
  const [initialFileIndex] = useState(() => restoredScrollIndex(list, Date.now()));
  const topFileRef = useRef(initialFileIndex);
  const { firstFileItem, filesPerItem } = layout;

  const onRangeChanged = useCallback(
    (range: ListRange) => {
      topFileRef.current = fileOfItem(range.startIndex, { firstFileItem, filesPerItem });
    },
    [firstFileItem, filesPerItem],
  );

  useEffect(() => {
    const topFile = topFileRef;
    return () => {
      dispatch(setFileListScrollIndex({ key: listKey, index: topFile.current }));
    };
  }, [dispatch, listKey]);

  return { initialItemIndex: itemOfFile(initialFileIndex, layout), onRangeChanged };
}
