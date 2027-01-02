import React, { useCallback, useMemo, useState } from "react";
import { StyleSheet, View, useWindowDimensions } from "react-native";
import { router } from "expo-router";
import { FolderPlus, FolderSimple } from "phosphor-react-native";
import { ActionBar, BehindActionBar } from "@shared/components/ActionBar";
import { EmptyState } from "@shared/components/EmptyState";
import { NotOpened } from "@shared/components/ErrorState";
import { HEADER_ICONS } from "@shared/components/headerIcons";
import { selectAllAction } from "@shared/components/menuItems";
import { NamePromptSheet } from "@shared/components/NamePromptSheet";
import { Screen } from "@shared/components/Screen";
import { ScreenHeader } from "@shared/components/ScreenHeader";
import type { HeaderAction, HeaderMenuSection } from "@shared/components/screenHeaderTypes";
import { ScreenList } from "@shared/components/ScreenList";
import { useDebouncedValue } from "@shared/hooks/useDebouncedValue";
import { usePullRefresh } from "@shared/hooks/usePullRefresh";
import { confirmDestructive } from "@shared/lib/confirmDestructive";
import { openRoute } from "@shared/navigation/openRoute";
import { useAuth } from "@core/providers/AuthContext";
import { FileCard, FolderCard } from "@features/files/components/FileGridCard";
import { FileItemSheets } from "@features/files/components/FileItemSheets";
import type { FileSheetItem } from "@features/files/components/FileItemSheets";
import { FileRow, FolderRow } from "@features/files/components/FileRow";
import { MoveItemsSheet } from "@features/files/components/MoveItemsSheet";
import { StorageLine } from "@features/files/components/StorageLine";
import { UploadLine } from "@features/files/components/UploadLine";
import { FILE_SEARCH_DEBOUNCE_MS } from "@features/files/fileSearch";
import { itemCount } from "@features/files/fileSerializer";
import type { FileRow as FileItem } from "@features/files/fileSerializer";
import { useFilesView } from "@features/files/filesView";
import { FOCUS_REFETCH_MAX_PAGES, folderFileRows } from "@features/files/folderFiles";
import type { FilesScope, FilesSortKey, SortDir } from "@features/files/folderFiles";
import { allFolders, findFolder, sortFolders } from "@features/files/folderTree";
import { useAddFiles } from "@features/files/useAddFiles";
import { useFileDownload } from "@features/files/useFileDownload";
import { useBulkDelete, useCreateFolder, useMoveItems } from "@features/files/useFileMutations";
import {
  useFileSearch,
  useFolderFiles,
  useFolderTree,
  useStorageUsage,
} from "@features/files/useFiles";
import { useFileSelection } from "@features/files/useFileSelection";
import { useUploads } from "@features/files/uploads";
import { NextPage } from "@shared/components/NextPage";
import { NoMatches } from "@shared/components/NoMatches";
import { useReadOnReturn } from "@shared/hooks/useReadOnReturn";
import { useSheetTarget } from "@shared/hooks/useSheetTarget";
import { GUTTER, SPACE } from "@theme/tokens";

const SORTS: { sortKey: FilesSortKey; sortDir: SortDir; label: string }[] = [
  { sortKey: "name", sortDir: "asc", label: "Name, A to Z" },
  { sortKey: "name", sortDir: "desc", label: "Name, Z to A" },
  { sortKey: "size", sortDir: "asc", label: "Smallest first" },
  { sortKey: "size", sortDir: "desc", label: "Largest first" },
];

const SCOPES: { key: FilesScope; label: string }[] = [
  { key: "all", label: "All files" },
  { key: "personal", label: "My files only" },
];

/** Files and folders of the root, or of one folder. Every folder is a screen of its own. */
export function FilesBrowser({ folderId = null }: { folderId?: string | null }) {
  const { width } = useWindowDimensions();
  const { organizationId } = useAuth();
  const { scope: chosenScope, gridMode, sortKey, sortDir, changeFilesView } = useFilesView();
  // A link can open a shared folder while only personal files are listed. It shows its content then.
  const [outsideScope, setOutsideScope] = useState(false);
  const scope = outsideScope ? "all" : chosenScope;
  const folderTree = useFolderTree(scope === "personal");
  useReadOnReturn(folderTree, "stale");
  const place = folderId && folderTree.data ? findFolder(folderTree.data, folderId) : null;
  if (folderId && scope === "personal" && folderTree.data && !place) setOutsideScope(true);

  const storage = useStorageUsage();
  const createFolder = useCreateFolder();
  const moveItems = useMoveItems();
  const bulkDelete = useBulkDelete();
  const download = useFileDownload();
  const add = useAddFiles(folderId);
  const itemSheet = useSheetTarget<FileSheetItem>();
  const { selecting, selected, start, stop, toggle, toggleAll } = useFileSelection();
  const [bulkMoveOpen, setBulkMoveOpen] = useState(false);
  const [namingFolder, setNamingFolder] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [everywhere, setEverywhere] = useState(false);

  const title = folderId ? (place?.folder.name ?? "Folder") : "Files";
  const subfolders = useMemo(
    () => (folderId ? place?.folder.children : folderTree.data) ?? [],
    [folderId, place, folderTree.data],
  );

  const { query: folderFiles, refreshFromTop: refreshFilesFromTop } = useFolderFiles(
    folderId,
    scope,
    sortKey,
    sortDir,
  );
  const isDeep = (folderFiles.data?.pages.length ?? 0) > FOCUS_REFETCH_MAX_PAGES;
  useReadOnReturn(
    { isStale: folderFiles.isStale && !isDeep, refetch: folderFiles.refetch },
    "stale",
  );

  // Folders narrow locally. Files match on the server once typing pauses, so a file on a
  // page not loaded yet is found too; until then the loaded pages narrow locally.
  // The search of a folder looks at what lies directly in it, the one of the root at everything.
  const searchedFolderId = everywhere ? null : folderId;
  const changeSearch = (text: string) => {
    setSearchQuery(text);
    if (!text.trim()) setEverywhere(false);
  };
  const typed = searchQuery.trim();
  const query = typed.toLowerCase();
  const searchTerm = useDebouncedValue(typed, FILE_SEARCH_DEBOUNCE_MS);
  const fileSearch = useFileSearch(searchedFolderId, scope, searchTerm);
  const searching =
    typed.length > 0 && searchTerm.length > 0 && (!!fileSearch.data || fileSearch.isError);
  const searchPending =
    typed.length > 0 && (typed !== searchTerm || fileSearch.isPending || fileSearch.isFetching);
  const listQuery = searching ? fileSearch : folderFiles;

  const { hasNextPage, isFetchingNextPage, fetchNextPage } = listQuery;
  const loadMore = useCallback(() => {
    if (hasNextPage && !isFetchingNextPage) void fetchNextPage();
  }, [hasNextPage, isFetchingNextPage, fetchNextPage]);

  const treeLoading = folderTree.isPending;
  const treeFailed = folderTree.isLoadingError;
  // A failed later page needs its own retry: the list end already fired.
  const filesFailed = listQuery.isFetchNextPageError || listQuery.isLoadingError;
  const retryLoad = () => {
    if (treeFailed || gone) void folderTree.refetch();
    if (listQuery.isFetchNextPageError) void fetchNextPage();
    else if (filesFailed) void listQuery.refetch();
  };
  const refresh = usePullRefresh(() =>
    Promise.all([folderTree.refetch(), searching ? fileSearch.refetch() : refreshFilesFromTop()]),
  );

  const folders = useMemo(() => {
    const searched = searchedFolderId ? subfolders : allFolders(folderTree.data ?? []);
    const shown = query
      ? searched.filter((node) => node.name.toLowerCase().includes(query))
      : subfolders;
    return sortFolders(shown, sortKey, sortDir);
  }, [searchedFolderId, subfolders, folderTree.data, query, sortKey, sortDir]);
  const files = useMemo(
    () =>
      searching ? folderFileRows(fileSearch.data, "") : folderFileRows(folderFiles.data, query),
    [searching, fileSearch.data, folderFiles.data, query],
  );
  const visibleIds = useMemo(
    () => [...folders.map((f) => f.id), ...files.map((f) => f.id)],
    [folders, files],
  );

  const nothing = visibleIds.length === 0;
  const loadingFiles = listQuery.isPending || searchPending;
  const waiting = treeLoading || loadingFiles || hasNextPage;
  // The list of a folder that is gone answers with no files, only the tree knows that it is gone.
  const unknown = nothing && !query && !!folderId && !!folderTree.data && !place && !waiting;
  const gone = unknown && !folderTree.isFetching;
  const state = nothing
    ? treeFailed || filesFailed || gone
      ? "error"
      : waiting || unknown
        ? "loading"
        : "ready"
    : "ready";

  const selectedFiles = files.filter((file) => selected.has(file.id));
  const selectedFolderIds = folders.filter((node) => selected.has(node.id)).map((node) => node.id);
  const selectedCount = selectedFiles.length + selectedFolderIds.length;
  const selection = { fileIds: selectedFiles.map((f) => f.id), folderIds: selectedFolderIds };
  // "All" covers every loaded item; files on pages not fetched yet stay out.
  const allSelected = !nothing && visibleIds.every((id) => selected.has(id));

  const confirmBulkDelete = () =>
    confirmDestructive({
      title: "Delete selected",
      message: [
        `${itemCount(selectedCount)} will move to trash.`,
        ...(selectedFolderIds.length > 0 ? ["Folders move with everything in them."] : []),
      ].join(" "),
      onConfirm: () => bulkDelete.mutate(selection, { onSuccess: stop }),
    });

  const downloadSelected = async () => {
    const targets = selectedFiles;
    stop();
    // No batch save on mobile; write each file to the device in turn (the SAF
    // folder grant is remembered after the first, so it only prompts once).
    for (const file of targets) {
      await download.saveToDevice(file.id, file.name, file.mimeType);
    }
  };

  const changeScope = (next: FilesScope) => {
    changeFilesView({ scope: next });
    stop();
    // The other scope may not have this folder.
    if (folderId) openRoute("/files");
  };

  const menu: HeaderMenuSection[] = [
    {
      title: "Sort by",
      items: SORTS.map(({ label, ...sort }) => ({
        key: `sort-${sort.sortKey}-${sort.sortDir}`,
        label,
        selected: sort.sortKey === sortKey && sort.sortDir === sortDir,
        onPress: () => changeFilesView(sort),
      })),
    },
    {
      title: "View as",
      items: [
        {
          key: "view-list",
          label: "List",
          icon: HEADER_ICONS.viewList,
          selected: !gridMode,
          onPress: () => changeFilesView({ gridMode: false }),
        },
        {
          key: "view-grid",
          label: "Grid",
          icon: HEADER_ICONS.viewGrid,
          selected: gridMode,
          onPress: () => changeFilesView({ gridMode: true }),
        },
      ],
    },
    {
      title: "Show",
      items: SCOPES.map(({ key, label }) => ({
        key: `scope-${key}`,
        label,
        selected: scope === key,
        onPress: () => changeScope(key),
      })),
    },
    {
      items: [
        {
          key: "select",
          label: "Select",
          icon: HEADER_ICONS.select,
          disabled: nothing,
          onPress: () => start(),
        },
        {
          key: "trash",
          label: "Trash",
          icon: HEADER_ICONS.trash,
          onPress: () => router.push("/files/trash"),
        },
      ],
    },
  ];

  const newMenu: HeaderMenuSection[] = [
    {
      items: [
        {
          key: "upload",
          label: "Upload files",
          icon: HEADER_ICONS.upload,
          onPress: () => void add.pickFiles(),
        },
        {
          key: "photo",
          label: "Take a photo",
          icon: HEADER_ICONS.camera,
          onPress: () => void add.takePhoto(),
        },
        {
          key: "folder",
          label: "New folder",
          icon: HEADER_ICONS.newFolder,
          onPress: () => setNamingFolder(true),
        },
      ],
    },
  ];

  const headerActions: HeaderAction[] = selecting
    ? [selectAllAction(allSelected, () => toggleAll(visibleIds))]
    : gone
      ? []
      : [{ key: "new", label: "New", icon: HEADER_ICONS.add, menu: newMenu }];

  const scopeLine = scope === "personal" ? "My files only" : undefined;

  const cardWidth = (width - GUTTER * 2 - SPACE.md) / 2;
  const refreshKey = folderTree.dataUpdatedAt;

  const itemProps = (id: string, item: FileSheetItem, open: () => void) => ({
    selected: selecting ? selected.has(id) : undefined,
    onPress: () => (selecting ? toggle(id) : open()),
    onLongPress: () => (selecting ? toggle(id) : start(id)),
    onMore: () => itemSheet.open(item),
  });

  const renderFile = (file: FileItem) => {
    const props = {
      file,
      organizationId,
      refreshKey,
      ...itemProps(file.id, { ...file, isFolder: false }, () =>
        router.push(`/files/${file.id}` as any),
      ),
    };
    return gridMode ? <FileCard {...props} width={cardWidth} /> : <FileRow {...props} />;
  };

  const folderItems = folders.map((folder) => {
    const props = {
      folder,
      ...itemProps(folder.id, { id: folder.id, name: folder.name, isFolder: true }, () =>
        router.push(`/files/folder/${folder.id}`),
      ),
    };
    return gridMode ? (
      <FolderCard key={folder.id} {...props} width={cardWidth} />
    ) : (
      <FolderRow key={folder.id} {...props} />
    );
  });

  return (
    <Screen
      header={
        <ScreenHeader
          variant={folderId ? "detail" : "root"}
          title={title}
          subtitle={folderId ? (place?.parent?.name ?? "Files") : scopeLine}
          search={
            selecting
              ? undefined
              : {
                  mode: "button",
                  placeholder: `Search in ${title}`,
                  value: searchQuery,
                  onChangeText: changeSearch,
                }
          }
          actions={headerActions}
          menu={selecting ? undefined : menu}
        />
      }
    >
      <BehindActionBar shown={selecting} replacesBar>
        <ScreenList
          // A mounted list cannot change its column count.
          key={gridMode ? "grid" : "list"}
          data={files}
          keyExtractor={(file) => file.id}
          numColumns={gridMode ? 2 : 1}
          columnWrapperStyle={gridMode ? styles.columns : undefined}
          renderItem={({ item }) => renderFile(item)}
          onEndReached={loadMore}
          onEndReachedThreshold={0.4}
          state={state}
          onRetry={retryLoad}
          error={
            gone ? (
              <NotOpened
                what="folder"
                error={null}
                onRetry={retryLoad}
                retrying={folderTree.isFetching}
              />
            ) : undefined
          }
          refresh={refresh}
          ListHeaderComponent={
            <>
              <UploadLine />
              {folders.length > 0 ? (
                <View style={gridMode ? styles.folderCards : undefined}>{folderItems}</View>
              ) : null}
            </>
          }
          empty={
            folders.length > 0 ? undefined : searchedFolderId && query ? (
              <NoMatches
                text={`Nothing in this folder matches "${typed}". Folders inside it were not searched.`}
                action={{ label: "Search everywhere", onPress: () => setEverywhere(true) }}
              />
            ) : query ? (
              <NoMatches query={typed} />
            ) : (
              <EmptyFolder
                title={folderId ? "This folder is empty" : "No files yet"}
                onUpload={() => void add.pickFiles()}
              />
            )
          }
          ListFooterComponent={
            nothing ? null : (
              <>
                <NextPage
                  loading={loadingFiles || isFetchingNextPage}
                  failed={treeFailed || filesFailed}
                  onRetry={retryLoad}
                />
                {!selecting && !searching && !folderId && storage.data ? (
                  <StorageLine usage={storage.data} />
                ) : null}
              </>
            )
          }
        />
      </BehindActionBar>

      {selecting ? (
        <ActionBar
          replacesBar
          title={selectedCount === 0 ? "Select items" : `${selectedCount} selected`}
          onClose={stop}
          closeLabel="Stop selecting"
          actions={[
            {
              key: "move",
              label: "Move to folder",
              icon: HEADER_ICONS.move.Icon,
              disabled: selectedCount === 0,
              onPress: () => setBulkMoveOpen(true),
            },
            {
              key: "download",
              label: "Download",
              icon: HEADER_ICONS.download.Icon,
              disabled: selectedFiles.length === 0,
              onPress: () => void downloadSelected(),
            },
            {
              key: "delete",
              label: "Delete",
              icon: HEADER_ICONS.trash.Icon,
              kind: "danger",
              disabled: selectedCount === 0,
              busy: bulkDelete.isPending,
              onPress: confirmBulkDelete,
            },
          ]}
        />
      ) : null}

      <FileItemSheets
        sheet={itemSheet}
        tree={folderTree}
        currentFolderId={searching ? undefined : folderId}
      />

      <MoveItemsSheet
        visible={bulkMoveOpen}
        onClose={() => setBulkMoveOpen(false)}
        what={itemCount(selectedCount)}
        tree={folderTree}
        excludeIds={new Set(selectedFolderIds)}
        currentFolderId={searching ? undefined : folderId}
        busy={moveItems.isPending}
        onPick={(targetFolderId) =>
          moveItems.mutate(
            { ...selection, targetFolderId },
            {
              onSuccess: () => {
                setBulkMoveOpen(false);
                stop();
              },
            },
          )
        }
      />

      <NamePromptSheet
        visible={namingFolder}
        title="New folder"
        cta="Create"
        placeholder="Folder name"
        icon={FolderPlus}
        pending={createFolder.isPending}
        onClose={() => setNamingFolder(false)}
        onSubmit={(name) =>
          createFolder.mutate(
            { name, parentId: folderId ?? undefined },
            { onSuccess: () => setNamingFolder(false) },
          )
        }
      />
    </Screen>
  );
}

/** Says nothing while files are on their way, the line above already does. */
function EmptyFolder({ title, onUpload }: { title: string; onUpload: () => void }) {
  const { count } = useUploads();
  if (count > 0) return null;
  return (
    <EmptyState
      icon={FolderSimple}
      title={title}
      text="Upload files or make a folder."
      action={{ label: "Upload files", onPress: onUpload }}
    />
  );
}

const styles = StyleSheet.create({
  columns: { gap: SPACE.md, paddingHorizontal: GUTTER, paddingBottom: SPACE.md },
  folderCards: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: SPACE.md,
    paddingHorizontal: GUTTER,
    paddingBottom: SPACE.md,
  },
});
