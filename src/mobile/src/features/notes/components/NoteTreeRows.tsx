import React from "react";
import { View } from "react-native";
import { IconTile } from "@shared/components/IconTile";
import { ItemCard } from "@shared/components/ItemCard";
import { ListRow } from "@shared/components/ListRow";
import { useTheme } from "@shared/hooks/useTheme";
import { CONTENT_ICONS } from "@shared/lib/contentIcons";
import { NoteMark } from "@features/notes/components/NoteMark";
import type { TreeNode } from "@features/notes/noteTree";

type NoteTreeItemProps = {
  node: TreeNode;
  /** A dragged note hovers over this folder. */
  highlighted?: boolean;
  onPress: () => void;
  onMore: () => void;
};

function Mark({ node }: { node: TreeNode }) {
  if (node.type === "folder") return <IconTile icon={CONTENT_ICONS.FOLDER} />;
  return <NoteMark icon={node.icon} isCanvas={node.isCanvas} />;
}

/** A folder only has its name, here and among the files. Its own last edit says nothing about it. */
function editedLine(node: TreeNode): string | undefined {
  if (node.type === "folder" || !node.editedAt) return undefined;
  return `Edited ${node.editedAt.toLowerCase()}`;
}

/** One note or folder of a list. */
export function NoteTreeRow({ node, highlighted = false, onPress, onMore }: NoteTreeItemProps) {
  const T = useTheme();
  return (
    <View style={highlighted ? { backgroundColor: T.accentSoft } : undefined}>
      <ListRow
        leading={<Mark node={node} />}
        title={node.title || "Untitled"}
        subtitle={editedLine(node)}
        onPress={onPress}
        onMore={onMore}
      />
    </View>
  );
}

/** The same as a card, two of them in a row. */
export function NoteTreeCard({ node, ...card }: NoteTreeItemProps) {
  return (
    <ItemCard
      {...card}
      title={node.title || "Untitled"}
      subtitle={editedLine(node)}
      mark={<Mark node={node} />}
    />
  );
}
