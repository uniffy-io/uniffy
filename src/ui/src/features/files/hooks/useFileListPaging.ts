import { useCallback, useMemo } from "react";
import { useAppDispatch } from "@/app/hooks";
import type {
  FilesItemsContext,
  FilesViewContext,
} from "@/features/files/components/list/FilesViewItems";
import { fetchNextFilesPage, retryFileList } from "@/features/files/store/fileListThunks";
import { listRequestRefused, type FileList } from "@/features/files/store/fileLists";

/** Reaching the last loaded row asks for the next page; the footer retries a failed one. */
export function useFileListPaging(
  listKey: string,
  list: FileList | undefined,
  items: FilesItemsContext,
) {
  const dispatch = useAppDispatch();
  const onEndReached = useCallback(() => {
    void dispatch(fetchNextFilesPage(listKey));
  }, [dispatch, listKey]);
  const onRetry = useCallback(() => {
    void dispatch(retryFileList(listKey));
  }, [dispatch, listKey]);

  const status = list?.status ?? null;
  const failedPage = list?.failedPage ?? null;
  const refused = listRequestRefused(list);
  const context = useMemo<FilesViewContext>(
    () => ({ ...items, paging: { status, failedPage, refused, onRetry } }),
    [items, status, failedPage, refused, onRetry],
  );
  return { context, onEndReached };
}
