import React from "react";

import { FolderPlus, FolderSimple, Robot } from "phosphor-react-native";
import { BottomSheet } from "@shared/components/BottomSheet";
import { SheetHeader } from "@shared/components/SheetHeader";
import { SheetRow } from "@shared/components/SheetRow";
import { SheetScroll } from "@shared/components/SheetScroll";
import type { SerializedAgentFolder } from "@features/chat/chatSerializer";

export function MoveAgentChatSheet({
  visible,
  folders,
  currentFolderId,
  pending,
  onClose,
  onPick,
  onNewFolder,
}: {
  visible: boolean;
  folders: SerializedAgentFolder[];
  currentFolderId: string | null;
  pending: boolean;
  onClose: () => void;
  /** Omitted folder id moves the chat back to the unfiled root. */
  onPick: (folderId?: string) => void;
  onNewFolder: () => void;
}) {
  return (
    <BottomSheet visible={visible} onClose={onClose}>
      <SheetHeader title="Move to folder" busy={pending} />
      <SheetScroll>
        <SheetRow
          icon={Robot}
          title="No folder"
          muted
          selected={!currentFolderId}
          disabled={pending}
          onPress={() => onPick(undefined)}
        />
        {folders.map((folder) => (
          <SheetRow
            key={folder.id}
            icon={FolderSimple}
            title={folder.name}
            selected={currentFolderId === folder.id}
            disabled={pending}
            onPress={() => onPick(folder.id)}
          />
        ))}
        <SheetRow icon={FolderPlus} title="New folder" onPress={onNewFolder} />
      </SheetScroll>
    </BottomSheet>
  );
}
