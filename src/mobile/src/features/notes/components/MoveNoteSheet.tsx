import React, { useState } from "react";
import {
  View,
  Text,
  TouchableOpacity,
  ScrollView,
  StyleSheet,
  ActivityIndicator,
} from "react-native";
import { FolderSimple, Check, CaretDown, CaretRight } from "phosphor-react-native";
import { AccessMode } from "@uniffy/proto/common/v1/common_pb";
import { BottomSheet } from "@shared/components/BottomSheet";
import { useTheme } from "@shared/hooks/useTheme";
import { FONT } from "@theme/typography";
import { useFolderPickerBranch } from "@features/notes/useNotesTree";
import { flattenTreePages } from "@features/notes/noteTree";
import type { NotePlacement, TreeNode } from "@features/notes/noteTree";
import { useMoveNote } from "@features/notes/useNoteMutations";
import { SpacePicker, type NoteSpace } from "@features/notes/components/SpacePicker";
import { confirmOrgMove } from "@features/notes/orgMoveConfirm";

export type MoveTarget = {
  note: NotePlacement;
  noteTitle: string;
};

const spaceOf = (accessMode: number): NoteSpace =>
  accessMode === AccessMode.OPEN_TO_ORG ? "organization" : "personal";

export function MoveNoteSheet({
  target,
  onClose,
}: {
  target: MoveTarget | null;
  onClose: () => void;
}) {
  const T = useTheme();
  const moveNote = useMoveNote();

  const [space, setSpace] = useState<NoteSpace>(spaceOf(target?.note.accessMode ?? 0));
  const [folderId, setFolderId] = useState<string | null>(target?.note.parentId ?? null);

  // Reset when a different note opens the sheet.
  const [lastTargetId, setLastTargetId] = useState(target?.note.id ?? null);
  if (target && target.note.id !== lastTargetId) {
    setLastTargetId(target.note.id);
    setSpace(spaceOf(target.note.accessMode));
    setFolderId(target.note.parentId);
  }

  const targetAccessMode =
    space === "organization" ? AccessMode.OPEN_TO_ORG : AccessMode.OWNER_ONLY;
  const accessModeChanged = target ? targetAccessMode !== target.note.accessMode : false;
  const parentChanged = target ? (folderId ?? "") !== (target.note.parentId ?? "") : false;
  const canMove = accessModeChanged || parentChanged;

  const performMove = () => {
    if (!target) return;
    moveNote.mutate({
      from: target.note,
      targetAccessMode: accessModeChanged ? targetAccessMode : undefined,
      parentId: parentChanged ? (folderId ?? "") : undefined,
    });
    onClose();
  };

  const handleMove = () => {
    if (accessModeChanged && targetAccessMode === AccessMode.OPEN_TO_ORG) {
      confirmOrgMove(performMove);
      return;
    }
    performMove();
  };

  return (
    <BottomSheet visible={!!target} onClose={onClose}>
      <View style={styles.header}>
        <Text style={[styles.title, { color: T.textBright }]} numberOfLines={1}>
          Move {target?.noteTitle ?? ""}
        </Text>
        <Text style={[styles.subtitle, { color: T.textDim }]}>Pick a destination</Text>
      </View>

      <SpacePicker
        value={space}
        onSelect={(next) => {
          setSpace(next);
          setFolderId(null);
        }}
      />

      <ScrollView style={styles.folderList} showsVerticalScrollIndicator={false}>
        <FolderRow
          label="No folder"
          depth={0}
          selected={folderId === null}
          onPress={() => setFolderId(null)}
        />
        {target ? (
          <FolderBranch
            // A space switch starts from a collapsed tree.
            key={space}
            space={space}
            parentId={null}
            depth={1}
            excludeId={target.note.id}
            selectedId={folderId}
            onSelect={setFolderId}
          />
        ) : null}
      </ScrollView>

      <TouchableOpacity
        style={[
          styles.moveBtn,
          { backgroundColor: T.accent, opacity: canMove && !moveNote.isPending ? 1 : 0.4 },
        ]}
        onPress={handleMove}
        disabled={!canMove || moveNote.isPending}
        activeOpacity={0.8}
      >
        <Text style={styles.moveBtnText}>{moveNote.isPending ? "Moving..." : "Move"}</Text>
      </TouchableOpacity>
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
  const T = useTheme();
  const branch = useFolderPickerBranch(space, parentId);
  const folders = flattenTreePages(branch.data?.pages).filter((f) => f.id !== excludeId);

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
      {branch.isLoading || branch.isFetchingNextPage ? (
        <View style={[styles.statusRow, { paddingLeft: 16 + depth * 18 }]}>
          <ActivityIndicator size="small" color={T.accent} />
        </View>
      ) : branch.hasNextPage ? (
        <TouchableOpacity
          style={[styles.statusRow, { paddingLeft: 16 + depth * 18 }]}
          onPress={() => branch.fetchNextPage()}
          activeOpacity={0.7}
        >
          <Text style={[styles.statusText, { color: T.accent }]}>Show more folders</Text>
        </TouchableOpacity>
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
  const [expanded, setExpanded] = useState(false);
  return (
    <>
      <FolderRow
        label={folder.title || "Untitled"}
        depth={depth}
        selected={selectedId === folder.id}
        onPress={() => onSelect(folder.id)}
        expanded={folder.hasChildren ? expanded : undefined}
        onToggle={() => setExpanded((open) => !open)}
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

function FolderRow({
  label,
  depth,
  selected,
  onPress,
  expanded,
  onToggle,
}: {
  label: string;
  depth: number;
  selected: boolean;
  onPress: () => void;
  /** Undefined when the folder holds no folders to open. */
  expanded?: boolean;
  onToggle?: () => void;
}) {
  const T = useTheme();
  const Caret = expanded ? CaretDown : CaretRight;
  return (
    <TouchableOpacity
      style={[
        styles.folderRow,
        { paddingLeft: 16 + depth * 18, backgroundColor: selected ? T.accentSoft : "transparent" },
      ]}
      onPress={onPress}
      activeOpacity={0.7}
    >
      {expanded !== undefined ? (
        <TouchableOpacity
          onPress={onToggle}
          hitSlop={{ top: 12, bottom: 12, left: 12, right: 8 }}
          accessibilityRole="button"
          accessibilityLabel={expanded ? `Collapse ${label}` : `Expand ${label}`}
        >
          <Caret size={13} color={T.textDim} weight="bold" />
        </TouchableOpacity>
      ) : (
        <View style={styles.caretSpacer} />
      )}
      <FolderSimple size={16} color={selected ? T.accent : T.textDim} weight="duotone" />
      <Text style={[styles.folderLabel, { color: selected ? T.accent : T.text }]} numberOfLines={1}>
        {label}
      </Text>
      {selected && <Check size={15} color={T.accent} weight="bold" />}
    </TouchableOpacity>
  );
}

const styles = StyleSheet.create({
  header: { paddingHorizontal: 20, paddingTop: 4, paddingBottom: 12, gap: 2 },
  title: { fontSize: 17, fontFamily: FONT.semibold },
  subtitle: { fontSize: 13, fontFamily: FONT.regular },
  folderList: { maxHeight: 260 },
  folderRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingRight: 16,
    paddingVertical: 11,
  },
  folderLabel: { flex: 1, fontSize: 14, fontFamily: FONT.regular },
  caretSpacer: { width: 13 },
  statusRow: { paddingRight: 16, paddingVertical: 11, alignItems: "flex-start" },
  statusText: { fontSize: 13, fontFamily: FONT.medium },
  moveBtn: {
    marginHorizontal: 20,
    marginTop: 14,
    paddingVertical: 13,
    borderRadius: 11,
    alignItems: "center",
  },
  moveBtnText: { fontSize: 15, fontFamily: FONT.semibold, color: "#fff" },
});
