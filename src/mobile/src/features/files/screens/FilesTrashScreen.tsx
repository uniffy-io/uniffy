import React, { useCallback, useMemo, useState } from "react";
import {
  View,
  Text,
  TouchableOpacity,
  FlatList,
  StyleSheet,
  Platform,
  RefreshControl,
  ActivityIndicator,
  Alert,
} from "react-native";
import { DotsThree, FolderSimple, Trash } from "phosphor-react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { DomainHeader } from "@shared/components/DomainHeader";
import { ActionSheet } from "@shared/components/ActionSheet";
import { LoadFailed } from "@shared/components/LoadFailed";
import { useTheme } from "@shared/hooks/useTheme";
import { BOTTOM_NAV_HEIGHT, FILE_COLORS } from "@theme/theme";
import { FONT } from "@theme/typography";
import { useFilesTrash } from "@features/files/useFiles";
import { trashItemRows, trashRowKey, type TrashRow } from "@features/files/trashItems";
import {
  useRestoreFile,
  useRestoreFolder,
  useBulkDelete,
  useEmptyTrash,
} from "@features/files/useFileMutations";

function getFileColor(ext: string) {
  return FILE_COLORS[ext.toLowerCase()] ?? FILE_COLORS.default;
}

type TrashSheetItem = { id: string; name: string; isFolder: boolean } | null;

export function FilesTrashScreen() {
  const T = useTheme();
  const insets = useSafeAreaInsets();
  const bottomPad =
    Platform.OS === "web" ? BOTTOM_NAV_HEIGHT + 34 : BOTTOM_NAV_HEIGHT + insets.bottom;
  const { query: trash, refreshFromTop } = useFilesTrash();
  const restoreFile = useRestoreFile();
  const restoreFolder = useRestoreFolder();
  const bulkDelete = useBulkDelete();
  const emptyTrash = useEmptyTrash();
  const [sheetItem, setSheetItem] = useState<TrashSheetItem>(null);

  const rows = useMemo(() => trashItemRows(trash.data), [trash.data]);
  const isEmpty = rows.length === 0 && !trash.hasNextPage;

  const { hasNextPage, isFetchingNextPage, fetchNextPage } = trash;
  const loadMore = useCallback(() => {
    if (hasNextPage && !isFetchingNextPage) void fetchNextPage();
  }, [hasNextPage, isFetchingNextPage, fetchNextPage]);
  // A failed later page needs its own retry: the list end already fired.
  const loadFailed = trash.isFetchNextPageError || (trash.isError && !trash.data);
  const retryLoad = () => {
    if (trash.isFetchNextPageError) void fetchNextPage();
    else void trash.refetch();
  };

  const restore = (item: NonNullable<TrashSheetItem>) => {
    if (item.isFolder) restoreFolder.mutate(item.id);
    else restoreFile.mutate(item.id);
  };

  const deletePermanently = (item: NonNullable<TrashSheetItem>) => {
    Alert.alert(
      "Delete permanently",
      `"${item.name}" will be deleted forever. This cannot be undone.`,
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Delete",
          style: "destructive",
          onPress: () =>
            bulkDelete.mutate({
              fileIds: item.isFolder ? [] : [item.id],
              folderIds: item.isFolder ? [item.id] : [],
              permanent: true,
            }),
        },
      ],
    );
  };

  const confirmEmpty = () => {
    Alert.alert(
      "Empty trash",
      "Permanently delete everything in the trash? This cannot be undone.",
      [
        { text: "Cancel", style: "cancel" },
        { text: "Empty trash", style: "destructive", onPress: () => emptyTrash.mutate() },
      ],
    );
  };

  const renderRow = (row: TrashRow) => {
    if (row.kind === "folder") {
      const { folder } = row;
      return (
        <View style={[styles.row, { borderBottomColor: T.border }]}>
          <View style={[styles.folderIcon, { backgroundColor: T.accentSoft }]}>
            <FolderSimple size={22} color={T.accent} weight="fill" />
          </View>
          <View style={{ flex: 1 }}>
            <Text style={[styles.itemName, { color: T.textBright }]} numberOfLines={1}>
              {folder.name}
            </Text>
            <Text style={[styles.itemMeta, { color: T.textDim }]}>
              {folder.itemCount === 1 ? "1 item" : `${folder.itemCount.toLocaleString()} items`}
              {folder.itemCount > 0 ? `, ${folder.size}` : ""}
            </Text>
          </View>
          <TouchableOpacity
            onPress={() => setSheetItem({ id: folder.id, name: folder.name, isFolder: true })}
            hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
          >
            <DotsThree size={22} color={T.textDim} weight="bold" />
          </TouchableOpacity>
        </View>
      );
    }
    const { file } = row;
    const color = getFileColor(file.ext);
    return (
      <View style={[styles.row, { borderBottomColor: T.border }]}>
        <View style={[styles.fileIcon, { backgroundColor: color + "18" }]}>
          <Text style={[styles.fileExt, { color }]}>{file.ext.toUpperCase() || "FILE"}</Text>
        </View>
        <View style={{ flex: 1 }}>
          <Text style={[styles.itemName, { color: T.textBright }]} numberOfLines={1}>
            {file.name}
          </Text>
          <Text style={[styles.itemMeta, { color: T.textDim }]}>{file.size}</Text>
        </View>
        <TouchableOpacity
          onPress={() => setSheetItem({ id: file.id, name: file.name, isFolder: false })}
          hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
        >
          <DotsThree size={22} color={T.textDim} weight="bold" />
        </TouchableOpacity>
      </View>
    );
  };

  return (
    <View style={[styles.container, { backgroundColor: T.pageBg }]}>
      <DomainHeader
        title="Trash"
        color={T.accent}
        icon="files"
        rightActions={
          <TouchableOpacity
            onPress={confirmEmpty}
            disabled={isEmpty || emptyTrash.isPending}
            hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
            style={{ opacity: isEmpty ? 0.4 : 1 }}
          >
            <Trash size={19} color="#FA5252" weight="bold" />
          </TouchableOpacity>
        }
      />

      {trash.isLoading && !trash.data && (
        <View style={styles.loadingWrap}>
          <ActivityIndicator size="large" color={T.accent} />
        </View>
      )}

      <FlatList
        data={rows}
        keyExtractor={trashRowKey}
        renderItem={({ item }) => renderRow(item)}
        showsVerticalScrollIndicator={false}
        contentContainerStyle={[styles.listContent, { paddingBottom: bottomPad }]}
        onEndReached={loadMore}
        onEndReachedThreshold={0.4}
        refreshControl={
          <RefreshControl
            refreshing={trash.isRefetching && !isFetchingNextPage}
            onRefresh={() => void refreshFromTop()}
            tintColor={T.accent}
            colors={[T.accent]}
          />
        }
        ListEmptyComponent={
          trash.isLoading || loadFailed || !isEmpty ? null : (
            <View style={styles.emptyState}>
              <View style={[styles.emptyIconWrap, { backgroundColor: T.accentSoft }]}>
                <Trash size={32} color={T.accent} weight="duotone" />
              </View>
              <Text style={[styles.emptyTitle, { color: T.textBright }]}>Trash is empty</Text>
              <Text style={[styles.emptySubtitle, { color: T.textDim }]}>
                Deleted files and folders show up here
              </Text>
            </View>
          )
        }
        ListFooterComponent={
          loadFailed ? (
            <LoadFailed onRetry={retryLoad} />
          ) : isFetchingNextPage ? (
            <ActivityIndicator size="small" color={T.accent} style={styles.footerSpinner} />
          ) : null
        }
      />

      <ActionSheet
        visible={!!sheetItem}
        onClose={() => setSheetItem(null)}
        title={sheetItem?.name ?? ""}
        icon="files"
        iconColor={T.accent}
        actions={[
          {
            icon: "repeat",
            label: sheetItem?.isFolder ? "Restore folder" : "Restore file",
            onPress: () => sheetItem && restore(sheetItem),
          },
          {
            icon: "trash-2",
            label: "Delete permanently",
            isDanger: true,
            onPress: () => sheetItem && deletePermanently(sheetItem),
          },
        ]}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  listContent: { paddingHorizontal: 16, flexGrow: 1 },
  footerSpinner: { paddingVertical: 20 },
  loadingWrap: { flex: 1, alignItems: "center", justifyContent: "center", paddingTop: 60 },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: 14,
    paddingVertical: 14,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  folderIcon: {
    width: 44,
    height: 44,
    borderRadius: 11,
    alignItems: "center",
    justifyContent: "center",
  },
  fileIcon: {
    width: 44,
    height: 44,
    borderRadius: 11,
    alignItems: "center",
    justifyContent: "center",
  },
  fileExt: { fontSize: 10, fontFamily: FONT.bold, letterSpacing: 0.5 },
  itemName: { fontSize: 15, fontFamily: FONT.semibold, flex: 1 },
  itemMeta: { fontSize: 12, fontFamily: FONT.regular, marginTop: 3 },
  emptyState: { alignItems: "center", paddingTop: 80, gap: 12, paddingHorizontal: 32 },
  emptyIconWrap: {
    width: 76,
    height: 76,
    borderRadius: 22,
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 4,
  },
  emptyTitle: { fontSize: 17, fontFamily: FONT.semibold },
  emptySubtitle: { fontSize: 14, fontFamily: FONT.regular, textAlign: "center" },
});
