import React from "react";
import { FlatList, StyleSheet, View } from "react-native";
import { FolderSimple, HardDrives } from "phosphor-react-native";
import { AppText } from "@shared/components/AppText";
import { BottomSheet } from "@shared/components/BottomSheet";
import { ListRow } from "@shared/components/ListRow";
import { PartState } from "@shared/components/PartState";
import { SheetHeader } from "@shared/components/SheetHeader";
import { useSheetScrollStyles } from "@shared/components/SheetScroll";
import { useTheme } from "@shared/hooks/useTheme";
import { flattenFolders } from "@features/files/folderTree";
import type { useFolderTree } from "@features/files/useFiles";
import { perPlatform } from "@theme/platform";
import { GUTTER, SPACE } from "@theme/tokens";

const INDENT = 20;
const ICON = perPlatform({ ios: 22, android: 24 });

/** Picks the folder that files and folders move to. */
export function MoveItemsSheet({
  visible,
  onClose,
  what,
  tree,
  excludeIds,
  currentFolderId,
  busy,
  onPick,
}: {
  visible: boolean;
  onClose: () => void;
  /** Name of the item, or how many there are. */
  what: string;
  tree: ReturnType<typeof useFolderTree>;
  excludeIds: ReadonlySet<string>;
  /** Where the items are now, null for the root. Undefined when a search found them anywhere. */
  currentFolderId?: string | null;
  busy: boolean;
  onPick: (folderId: string | undefined) => void;
}) {
  const T = useTheme();
  const scrollStyles = useSheetScrollStyles();
  const options = visible ? flattenFolders(tree.data ?? [], excludeIds) : [];
  const inRoot = currentFolderId === null;
  return (
    <BottomSheet visible={visible} onClose={onClose}>
      <SheetHeader title="Move to" subtitle={what} busy={busy} />
      <FlatList
        data={options}
        keyExtractor={(option) => option.id}
        {...scrollStyles}
        ListHeaderComponent={
          <ListRow
            icon={HardDrives}
            title="Files"
            value={inRoot ? "Here now" : undefined}
            disabled={busy || inRoot}
            separator={false}
            onPress={() => onPick(undefined)}
          />
        }
        ListEmptyComponent={
          tree.data ? (
            <AppText variant="subhead" tone="secondary" style={styles.none}>
              There are no other folders.
            </AppText>
          ) : (
            <PartState query={tree} what="Folders" />
          )
        }
        renderItem={({ item }) => {
          const here = item.id === currentFolderId;
          return (
            <ListRow
              leading={
                <View style={{ marginLeft: item.depth * INDENT }}>
                  <FolderSimple size={ICON} color={here || busy ? T.textFaint : T.textDim} />
                </View>
              }
              title={item.name}
              value={here ? "Here now" : undefined}
              disabled={busy || here}
              separator={false}
              onPress={() => onPick(item.id)}
            />
          );
        }}
      />
    </BottomSheet>
  );
}

const styles = StyleSheet.create({
  none: { paddingHorizontal: GUTTER, paddingVertical: SPACE.md },
});
