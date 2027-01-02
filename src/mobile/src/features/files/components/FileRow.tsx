import React from "react";
import { StyleSheet, View } from "react-native";
import { IconTile } from "@shared/components/IconTile";
import { ListRow } from "@shared/components/ListRow";
import { SelectMark } from "@shared/components/SelectMark";
import { useTheme } from "@shared/hooks/useTheme";
import { CONTENT_ICONS } from "@shared/lib/contentIcons";
import { FileThumb } from "@features/files/components/FileThumb";
import type { FileRow as FileItem, FolderNode } from "@features/files/fileSerializer";
import { SPACE } from "@theme/tokens";

export type SelectableProps = {
  /** Undefined while nothing is being selected. */
  selected?: boolean;
  onPress: () => void;
  onLongPress: () => void;
  onMore: () => void;
};

export type FileItemProps = SelectableProps & {
  file: FileItem;
  organizationId: string | null;
  refreshKey: number;
};

export type FolderItemProps = SelectableProps & { folder: FolderNode };

export function FileRow({ file, organizationId, refreshKey, ...row }: FileItemProps) {
  return (
    <SelectableRow
      {...row}
      title={file.name}
      subtitle={file.size}
      leading={
        <FileThumb
          fileId={file.id}
          organizationId={organizationId}
          mimeType={file.mimeType}
          ext={file.ext}
          version={file.version}
          refreshKey={refreshKey}
        />
      }
    />
  );
}

export function FolderRow({ folder, ...row }: FolderItemProps) {
  return (
    <SelectableRow
      {...row}
      title={folder.name}
      leading={<IconTile icon={CONTENT_ICONS.FOLDER} />}
    />
  );
}

function SelectableRow({
  title,
  subtitle,
  leading,
  selected,
  onPress,
  onLongPress,
  onMore,
}: SelectableProps & { title: string; subtitle?: string; leading: React.ReactNode }) {
  const T = useTheme();
  const selecting = selected !== undefined;
  return (
    <View style={selected && { backgroundColor: T.accentSoft }}>
      <ListRow
        leading={
          selecting ? (
            <View style={styles.leading}>
              <SelectMark selected={selected} />
              {leading}
            </View>
          ) : (
            leading
          )
        }
        title={title}
        subtitle={subtitle || undefined}
        onPress={onPress}
        onLongPress={onLongPress}
        onMore={selecting ? undefined : onMore}
        accessibilityRole={selecting ? "checkbox" : "button"}
        checked={selected}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  leading: { flexDirection: "row", alignItems: "center", gap: SPACE.md },
});
