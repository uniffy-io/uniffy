import React, { useState } from "react";
import { ScrollView, StyleSheet, View } from "react-native";
import {
  ArrowDown,
  ArrowUp,
  Code,
  File,
  Image,
  ListDashes,
  MathOperations,
  PencilSimple,
  SpeakerHigh,
  Table,
  Trash,
  VideoCamera,
} from "phosphor-react-native";
import type { Icon as PhosphorIcon } from "phosphor-react-native";
import { ActionSheet } from "@shared/components/ActionSheet";
import type { ActionItem } from "@shared/components/ActionSheet";
import { BottomSheet } from "@shared/components/BottomSheet";
import { FormNotice } from "@shared/components/FormNotice";
import { MarkdownRenderer } from "@shared/components/MarkdownRenderer";
import { SheetHeader } from "@shared/components/SheetHeader";
import { TextField } from "@shared/components/TextField";
import { useSheetTarget } from "@shared/hooks/useSheetTarget";
import { confirmDestructive } from "@shared/lib/confirmDestructive";
import type { Piece } from "@shared/mentions/shownText";
import { blockText, type BlockText } from "@shared/editor/blockText";
import { GUTTER, SPACE } from "@theme/tokens";

const PREVIEW_HEIGHT = 290;

const KINDS: Partial<Record<Piece["kind"], { name: string; icon: PhosphorIcon }>> = {
  table: { name: "Table", icon: Table },
  picture: { name: "Picture", icon: Image },
  video: { name: "Video", icon: VideoCamera },
  audio: { name: "Sound", icon: SpeakerHigh },
  toc: { name: "Table of contents", icon: ListDashes },
  formula: { name: "Formula", icon: MathOperations },
  fence: { name: "Code", icon: Code },
};

/** A closed block as it was when it was tapped. */
export type OpenBlock = {
  block: Piece;
  /** What the reading page shows for it. Empty when that needs the rest of the text. */
  preview: string;
  canMoveUp: boolean;
  canMoveDown: boolean;
};

/** What can be done with a block that stands closed in the editor. */
export function BlockSheet({
  target,
  visible,
  onClose,
  onEditTable,
  onSaveText,
  onMove,
  onDelete,
}: {
  target: OpenBlock | null;
  visible: boolean;
  onClose: () => void;
  onEditTable: (block: Piece) => void;
  /** False when somebody else changed the block in the meantime. */
  onSaveText: (block: Piece, text: string) => boolean;
  onMove: (block: Piece, by: 1 | -1) => void;
  onDelete: (block: Piece) => void;
}) {
  const textSheet = useSheetTarget<{ block: Piece; field: BlockText }>();
  if (!target) return null;
  const { block, preview } = target;
  const { name, icon } = KINDS[block.kind] ?? { name: "Block", icon: File };
  const field = blockText(block);
  const isPlayed = block.kind === "video" || block.kind === "audio";

  const actions: ActionItem[] = [];
  if (block.kind === "table") {
    actions.push({ icon: PencilSimple, label: "Edit table", onPress: () => onEditTable(block) });
  }
  if (field) {
    actions.push({
      icon: PencilSimple,
      label: `Edit ${field.label.toLowerCase()}`,
      onPress: () => textSheet.open({ block, field }),
    });
  }
  actions.push(
    {
      icon: ArrowUp,
      label: "Move up",
      disabled: !target.canMoveUp,
      onPress: () => onMove(block, -1),
    },
    {
      icon: ArrowDown,
      label: "Move down",
      disabled: !target.canMoveDown,
      onPress: () => onMove(block, 1),
    },
    {
      icon: Trash,
      label: "Delete",
      isDanger: true,
      onPress: () =>
        confirmDestructive({
          title: `Delete ${name.toLowerCase()}`,
          message:
            block.kind === "fence"
              ? "The lines of the code stay as plain text."
              : "It is taken out of the text.",
          onConfirm: () => onDelete(block),
        }),
    },
  );

  return (
    <>
      <ActionSheet
        visible={visible}
        onClose={onClose}
        title={name}
        icon={icon}
        header={
          preview ? (
            <ScrollView style={styles.preview} contentContainerStyle={styles.previewContent}>
              {/* A tap on a name in it would lead away from the text that is being written. */}
              <View pointerEvents={isPlayed ? "auto" : "none"}>
                <MarkdownRenderer content={preview} />
              </View>
            </ScrollView>
          ) : undefined
        }
        actions={actions}
      />
      {textSheet.target ? (
        <BlockTextSheet
          {...textSheet.target}
          visible={textSheet.visible}
          onClose={textSheet.close}
          onSave={onSaveText}
        />
      ) : null}
    </>
  );
}

function BlockTextSheet({
  block,
  field,
  visible,
  onClose,
  onSave,
}: {
  block: Piece;
  field: BlockText;
  visible: boolean;
  onClose: () => void;
  onSave: (block: Piece, text: string) => boolean;
}) {
  const [text, setText] = useState(field.text);
  const [refused, setRefused] = useState(false);

  const [wasVisible, setWasVisible] = useState(visible);
  if (visible !== wasVisible) {
    setWasVisible(visible);
    if (visible) {
      setText(field.text);
      setRefused(false);
    }
  }

  const isSource = block.kind === "fence" || block.kind === "formula";
  const isMissing = block.kind === "formula" && !text.trim();
  const save = () => {
    if (isMissing) return;
    if (onSave(block, text)) onClose();
    else setRefused(true);
  };
  return (
    <BottomSheet visible={visible} onClose={onClose}>
      <SheetHeader
        title={field.label}
        actions={[{ label: "Save", onPress: save, disabled: isMissing }]}
      />
      <View style={styles.body}>
        {refused ? (
          <FormNotice>Somebody else changed this. Copy your text and open it again.</FormNotice>
        ) : null}
        <TextField
          value={text}
          onChangeText={setText}
          placeholder={field.label}
          accessibilityLabel={field.label}
          autoFocus
          multiline={field.multiline}
          autoCapitalize={isSource ? "none" : "sentences"}
          autoCorrect={!isSource}
          returnKeyType={field.multiline ? "default" : "done"}
          onSubmitEditing={field.multiline ? undefined : save}
        />
      </View>
    </BottomSheet>
  );
}

const styles = StyleSheet.create({
  preview: { flexGrow: 0, maxHeight: PREVIEW_HEIGHT },
  previewContent: { paddingHorizontal: GUTTER, paddingBottom: SPACE.md },
  body: { paddingHorizontal: GUTTER, paddingBottom: SPACE.sm, gap: SPACE.lg },
});
