import React from "react";
import { IconTile } from "@shared/components/IconTile";
import { ItemCard } from "@shared/components/ItemCard";
import { CONTENT_ICONS } from "@shared/lib/contentIcons";
import type { FileItemProps, FolderItemProps } from "@features/files/components/FileRow";
import { FileThumb } from "@features/files/components/FileThumb";

export function FileCard({
  file,
  organizationId,
  refreshKey,
  ...card
}: FileItemProps & { width: number }) {
  return (
    <ItemCard
      {...card}
      title={file.name}
      subtitle={file.size}
      cover={
        <FileThumb
          fill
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

export function FolderCard({ folder, ...card }: FolderItemProps & { width: number }) {
  return <ItemCard {...card} title={folder.name} mark={<IconTile icon={CONTENT_ICONS.FOLDER} />} />;
}
