import type { ReactNode } from "react";
import { renderFileIcon } from "@/features/files/components/list/utils";

const KIND_LABELS = { audio: "Audio", image: "Image", video: "Video" } as const;

interface MediaNoticeProps {
  kind: keyof typeof KIND_LABELS;
  name?: string;
  children?: ReactNode;
}

/** Takes the place of a media block that has nothing to show or play. */
export function MediaNotice({
  kind,
  name,
  children = "This file is not available.",
}: MediaNoticeProps) {
  const label = name || KIND_LABELS[kind];
  // No <p> here: the editor gives every paragraph inside it its own size and padding.
  return (
    <div className="media-notice flex h-full items-center gap-3 rounded-lg bg-muted px-3 py-2.5 text-sm">
      {renderFileIcon(`${kind}/*`, 24, "shrink-0 text-muted-foreground")}
      <div className="min-w-0">
        <span className="block truncate font-medium text-foreground" title={label}>
          {label}
        </span>
        <span className="block text-muted-foreground">{children}</span>
      </div>
    </div>
  );
}
