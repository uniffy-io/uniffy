import React from "react";
import { Camera, File, FileAudio, FolderOpen, Image } from "phosphor-react-native";
import { ActionSheet } from "@shared/components/ActionSheet";
import { alertFailure } from "@shared/lib/alertFailure";
import { pickDocuments, pickPhotos, takePhoto, type PickedFile } from "@shared/files/pickFiles";

const tellNotOpened = alertFailure("Could not insert", "The files could not be opened.");

/** What can go into a text at the cursor. */
export function InsertSheet({
  visible,
  onClose,
  onPicked,
  onExistingFile,
}: {
  visible: boolean;
  onClose: () => void;
  onPicked: (files: readonly PickedFile[]) => void;
  onExistingFile: () => void;
}) {
  const pick = (from: () => Promise<PickedFile[]>) => () =>
    void from().then(onPicked).catch(tellNotOpened);
  return (
    <ActionSheet
      visible={visible}
      onClose={onClose}
      title="Insert"
      actions={[
        { icon: Image, label: "Photo or video", onPress: pick(pickPhotos) },
        { icon: Camera, label: "Take a photo", onPress: pick(takePhoto) },
        {
          icon: FileAudio,
          label: "Sound or video file",
          onPress: pick(() => pickDocuments(["audio/*", "video/*"])),
        },
        { icon: File, label: "Other file", onPress: pick(() => pickDocuments()) },
        {
          icon: FolderOpen,
          label: "File from Uniffy",
          sublabel: "Adds a mention of it",
          onPress: onExistingFile,
        },
      ]}
    />
  );
}
