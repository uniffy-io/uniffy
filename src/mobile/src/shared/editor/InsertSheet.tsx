import React from "react";
import { Camera, File, FileAudio, FolderOpen, Image } from "phosphor-react-native";
import { ActionSheet } from "@shared/components/ActionSheet";
import { alertFailure } from "@shared/lib/alertFailure";
import { pickDocuments, pickPhotos, takePhoto, type PickedFile } from "@shared/files/pickFiles";

const NOT_OPENED = "The files could not be opened.";
const TELL_NOT_OPENED = {
  Insert: alertFailure("Could not insert", NOT_OPENED),
  Attach: alertFailure("Could not attach", NOT_OPENED),
};

/** Files that can go into a text at the cursor, or along with a message. */
export function InsertSheet({
  title = "Insert",
  visible,
  onClose,
  onPicked,
  onExistingFile,
}: {
  title?: keyof typeof TELL_NOT_OPENED;
  visible: boolean;
  onClose: () => void;
  onPicked: (files: readonly PickedFile[]) => void;
  onExistingFile?: () => void;
}) {
  const pick = (from: () => Promise<PickedFile[]>) => () =>
    void from().then(onPicked).catch(TELL_NOT_OPENED[title]);
  return (
    <ActionSheet
      visible={visible}
      onClose={onClose}
      title={title}
      actions={[
        { icon: Image, label: "Photo or video", onPress: pick(pickPhotos) },
        { icon: Camera, label: "Take a photo", onPress: pick(takePhoto) },
        {
          icon: FileAudio,
          label: "Sound or video file",
          onPress: pick(() => pickDocuments(["audio/*", "video/*"])),
        },
        { icon: File, label: "Other file", onPress: pick(() => pickDocuments()) },
        ...(onExistingFile
          ? [
              {
                icon: FolderOpen,
                label: "File from Uniffy",
                sublabel: "Adds a mention of it",
                onPress: onExistingFile,
              },
            ]
          : []),
      ]}
    />
  );
}
