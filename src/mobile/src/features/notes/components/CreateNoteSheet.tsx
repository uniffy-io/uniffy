import React, { useState } from "react";
import { StyleSheet, View } from "react-native";
import { FolderPlus, NotePencil } from "phosphor-react-native";
import { router } from "expo-router";
import { AccessMode } from "@uniffy/proto/common/v1/common_pb";
import { NodeType } from "@uniffy/proto/notes/v1/notes_pb";
import { BottomSheet } from "@shared/components/BottomSheet";
import { Button } from "@shared/components/Button";
import { SheetHeader } from "@shared/components/SheetHeader";
import { SheetRow } from "@shared/components/SheetRow";
import { TextField } from "@shared/components/TextField";
import { alertFailure } from "@shared/lib/alertFailure";
import { useCreateNote } from "@features/notes/useNoteMutations";
import { SpacePicker } from "@features/notes/components/SpacePicker";
import { GUTTER, SPACE } from "@theme/tokens";

type CreateNoteSheetProps = {
  visible: boolean;
  onClose: () => void;
  /** Folder the new item lands in. Undefined creates at the root. */
  parentId?: string;
  /** Space the new item joins. Inside a folder this is the folder's own mode,
   * which is why the space picker is hidden there - a child cannot diverge. */
  accessMode: AccessMode;
  /** Hides the space picker when the destination is already fixed. */
  lockSpace?: boolean;
};

export function CreateNoteSheet({
  visible,
  onClose,
  parentId,
  accessMode,
  lockSpace = false,
}: CreateNoteSheetProps) {
  const createNote = useCreateNote();
  const [space, setSpace] = useState<AccessMode>(accessMode);
  const [folderName, setFolderName] = useState("");
  const [namingFolder, setNamingFolder] = useState(false);

  // The sheet stays mounted between opens; re-seed from the prop on each open
  // so switching the list's space filter is reflected in the picker.
  const [wasVisible, setWasVisible] = useState(visible);
  if (visible !== wasVisible) {
    setWasVisible(visible);
    if (visible) {
      setSpace(accessMode);
      setNamingFolder(false);
      setFolderName("");
    }
  }

  const effectiveMode = lockSpace ? accessMode : space;

  const createFolder = () => {
    createNote.mutate(
      {
        title: folderName.trim() || "New Folder",
        content: "",
        parentId,
        accessMode: effectiveMode,
        nodeType: NodeType.FOLDER,
      },
      {
        onSuccess: onClose,
        onError: alertFailure("Could not create folder", "The folder was not made."),
      },
    );
  };

  const openEditor = () => {
    const params = new URLSearchParams();
    if (parentId) params.set("parentId", parentId);
    params.set("accessMode", String(effectiveMode));
    onClose();
    router.push(`/notes/edit?${params.toString()}` as any);
  };

  return (
    <BottomSheet visible={visible} onClose={onClose}>
      <SheetHeader title={namingFolder ? "New folder" : "New"} />

      {!lockSpace && (
        <SpacePicker
          value={space === AccessMode.OPEN_TO_ORG ? "organization" : "personal"}
          onSelect={(next) =>
            setSpace(next === "organization" ? AccessMode.OPEN_TO_ORG : AccessMode.OWNER_ONLY)
          }
        />
      )}

      {namingFolder ? (
        <View style={styles.folder}>
          <TextField
            value={folderName}
            onChangeText={setFolderName}
            placeholder="Folder name"
            autoFocus
            returnKeyType="done"
            onSubmitEditing={createFolder}
          />
          <Button full label="Create" busy={createNote.isPending} onPress={createFolder} />
        </View>
      ) : (
        <>
          <SheetRow
            icon={NotePencil}
            title="Note"
            subtitle="Opens the editor"
            onPress={openEditor}
          />
          <SheetRow
            icon={FolderPlus}
            title="Folder"
            subtitle="Keeps notes together"
            onPress={() => setNamingFolder(true)}
          />
        </>
      )}
    </BottomSheet>
  );
}

const styles = StyleSheet.create({
  folder: {
    paddingHorizontal: GUTTER,
    paddingTop: SPACE.xs,
    paddingBottom: SPACE.sm,
    gap: SPACE.lg,
  },
});
