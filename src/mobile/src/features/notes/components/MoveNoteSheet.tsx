import React, { useState } from "react";
import { StyleSheet, View } from "react-native";
import { CaretDown, CaretUp, FolderSimple, Notebook } from "phosphor-react-native";
import { AccessMode } from "@uniffy/proto/common/v1/common_pb";
import { AppText } from "@shared/components/AppText";
import { BottomSheet } from "@shared/components/BottomSheet";
import { Button } from "@shared/components/Button";
import { IconButton } from "@shared/components/IconButton";
import { ListRow } from "@shared/components/ListRow";
import { LoadingState } from "@shared/components/LoadingState";
import { RetryLine } from "@shared/components/RetryLine";
import { SheetHeader } from "@shared/components/SheetHeader";
import { SheetScroll } from "@shared/components/SheetScroll";
import { useTheme } from "@shared/hooks/useTheme";
import { useFolderPickerBranch } from "@features/notes/useNotesTree";
import { accessAfterMove, flattenTreePages } from "@features/notes/noteTree";
import type { NotePlacement, TreeNode } from "@features/notes/noteTree";
import { useNoteMove } from "@features/notes/useNoteMove";
import { SpacePicker, type NoteSpace } from "@features/notes/components/SpacePicker";
import { perPlatform } from "@theme/platform";
import { GUTTER, SPACE } from "@theme/tokens";

const INDENT = 20;
const FOLDER_ICON = perPlatform({ ios: 22, android: 24 });

export type MoveTarget = {
  note: NotePlacement;
  noteTitle: string;
};

const spaceOf = (accessMode: number): NoteSpace =>
  accessMode === AccessMode.OPEN_TO_ORG ? "organization" : "personal";

export function MoveNoteSheet({
  target,
  visible,
  onClose,
}: {
  target: MoveTarget | null;
  visible: boolean;
  onClose: () => void;
}) {
  const { move, moving } = useNoteMove();

  const [space, setSpace] = useState<NoteSpace>(spaceOf(target?.note.accessMode ?? 0));
  const [folderId, setFolderId] = useState<string | null>(target?.note.parentId ?? null);

  // Every opening starts from the place the note is in now.
  const [wasVisible, setWasVisible] = useState(visible);
  if (visible !== wasVisible) {
    setWasVisible(visible);
    if (visible && target) {
      setSpace(spaceOf(target.note.accessMode));
      setFolderId(target.note.parentId);
    }
  }

  const targetAccessMode = target
    ? accessAfterMove(
        target.note.accessMode,
        space === "organization" ? AccessMode.OPEN_TO_ORG : AccessMode.OWNER_ONLY,
      )
    : undefined;
  const parentChanged = target ? (folderId ?? "") !== (target.note.parentId ?? "") : false;
  const canMove = targetAccessMode !== undefined || parentChanged;

  const handleMove = () => {
    if (!target) return;
    const parentId = parentChanged ? (folderId ?? "") : undefined;
    move({ from: target.note, targetAccessMode, parentId }, onClose);
  };

  return (
    <BottomSheet visible={visible} onClose={onClose} style={styles.sheet}>
      <SheetHeader
        title="Move to"
        subtitle={target?.noteTitle || "Untitled"}
        busy={moving}
        actions={[{ label: "Move", onPress: handleMove, disabled: !canMove || moving }]}
      />

      <SpacePicker
        value={space}
        onSelect={(next) => {
          setSpace(next);
          setFolderId(null);
        }}
      />

      <SheetScroll>
        <ListRow
          icon={Notebook}
          title="No folder"
          selected={folderId === null}
          onPress={() => setFolderId(null)}
          separator={false}
        />
        {visible && target ? (
          <FolderBranch
            // A space switch starts from a collapsed tree.
            key={space}
            space={space}
            parentId={null}
            depth={0}
            excludeId={target.note.id}
            selectedId={folderId}
            onSelect={setFolderId}
          />
        ) : null}
      </SheetScroll>
    </BottomSheet>
  );
}

type BranchProps = {
  space: NoteSpace;
  parentId: string | null;
  depth: number;
  /** The moved note: hiding it hides its whole subtree, since a folder cannot hold itself. */
  excludeId: string;
  selectedId: string | null;
  onSelect: (folderId: string) => void;
};

/** One level of folders, loaded when its parent opens. */
function FolderBranch({ space, parentId, depth, excludeId, selectedId, onSelect }: BranchProps) {
  const branch = useFolderPickerBranch(space, parentId);
  const folders = flattenTreePages(branch.data?.pages).filter((f) => f.id !== excludeId);
  const inset = { paddingLeft: GUTTER + depth * INDENT };

  return (
    <>
      {folders.map((folder) => (
        <FolderNode
          key={folder.id}
          folder={folder}
          space={space}
          depth={depth}
          excludeId={excludeId}
          selectedId={selectedId}
          onSelect={onSelect}
        />
      ))}
      {branch.isPending || branch.isFetchingNextPage ? (
        <LoadingState rows={2} part />
      ) : branch.isError ? (
        <RetryLine
          text="Folders could not be loaded"
          onRetry={() => void branch.refetch()}
          style={inset}
        />
      ) : branch.hasNextPage ? (
        <Button
          size="small"
          kind="plain"
          label="Show more"
          onPress={() => void branch.fetchNextPage()}
          style={[styles.start, { marginLeft: depth * INDENT }]}
        />
      ) : folders.length === 0 && depth === 0 ? (
        <AppText variant="subhead" tone="secondary" style={[styles.note, inset]}>
          There are no folders here.
        </AppText>
      ) : null}
    </>
  );
}

function FolderNode({
  folder,
  space,
  depth,
  excludeId,
  selectedId,
  onSelect,
}: Omit<BranchProps, "parentId"> & { folder: TreeNode }) {
  const T = useTheme();
  const [expanded, setExpanded] = useState(false);
  const title = folder.title || "Untitled";
  const selected = selectedId === folder.id;
  const toggle = folder.hasChildren
    ? {
        label: expanded ? `Close ${title}` : `Open ${title}`,
        onPress: () => setExpanded((open) => !open),
      }
    : undefined;
  return (
    <>
      <ListRow
        leading={
          <View style={{ marginLeft: depth * INDENT }}>
            <FolderSimple size={FOLDER_ICON} color={T.textDim} />
          </View>
        }
        title={title}
        selected={selected}
        onPress={() => onSelect(folder.id)}
        spokenActions={toggle && [toggle]}
        separator={false}
        trailing={
          toggle ? (
            <IconButton
              icon={expanded ? CaretUp : CaretDown}
              iconSize={18}
              tone="secondary"
              {...toggle}
              style={styles.caret}
            />
          ) : undefined
        }
      />
      {expanded ? (
        <FolderBranch
          space={space}
          parentId={folder.id}
          depth={depth + 1}
          excludeId={excludeId}
          selectedId={selectedId}
          onSelect={onSelect}
        />
      ) : null}
    </>
  );
}

const styles = StyleSheet.create({
  // Branches load one by one. A fixed height keeps the sheet from growing under the finger.
  sheet: { height: "72%" },
  caret: { marginRight: -SPACE.md, marginVertical: -SPACE.sm },
  note: { gap: SPACE.sm, paddingRight: GUTTER, paddingVertical: SPACE.md },
  start: { alignSelf: "flex-start" },
});
