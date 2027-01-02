import React from "react";
import { StyleSheet, View } from "react-native";
import { IconTile } from "@shared/components/IconTile";
import { useFills } from "@shared/components/surfaceLevel";
import { useTheme } from "@shared/hooks/useTheme";
import { supportsThumbnail } from "@shared/media/fileUrls";
import { Thumbnail } from "@shared/media/Thumbnail";
import { fileColor, fileKind } from "@shared/files/fileKinds";
import { readableTint } from "@theme/contrast";
import { RADIUS } from "@theme/tokens";

type FileThumbProps = {
  fileId: string;
  organizationId?: string | null;
  mimeType?: string;
  ext: string;
  version?: number;
  /** Takes the size of the parent, in place of the square of a row. */
  fill?: boolean;
  // Bump to force a fresh thumbnail attempt (e.g. the list's pull-to-refresh).
  refreshKey?: number;
};

/**
 * File preview tile for rows and cards: the server-generated thumbnail for
 * image/pdf/video files, and the icon of the type for everything else or when
 * the thumbnail is missing or not yet generated.
 */
export function FileThumb({
  fileId,
  organizationId,
  mimeType,
  ext,
  fill = false,
  refreshKey,
  version,
}: FileThumbProps) {
  const fallback = fill ? (
    <TypeFill ext={ext} mimeType={mimeType} />
  ) : (
    <IconTile icon={fileKind(ext, mimeType).icon} color={fileColor(ext)} />
  );
  if (!organizationId || !supportsThumbnail(mimeType)) return fallback;
  return (
    <View style={fill ? StyleSheet.absoluteFill : styles.tile}>
      <Thumbnail
        fileId={fileId}
        organizationId={organizationId}
        version={version}
        refreshKey={refreshKey}
        fallback={fallback}
      />
    </View>
  );
}

/** Icon of a file type on a surface of any size. */
function TypeFill({ ext, mimeType }: { ext: string; mimeType?: string }) {
  const T = useTheme();
  const fills = useFills();
  const color = fileColor(ext);
  const tint = color ? readableTint(color, T) : { fg: T.textDim, bg: fills.control };
  const Icon = fileKind(ext, mimeType).icon;
  return (
    <View style={[StyleSheet.absoluteFill, styles.center, { backgroundColor: tint.bg }]}>
      <Icon size={44} color={tint.fg} />
    </View>
  );
}

const styles = StyleSheet.create({
  tile: {
    width: 40,
    height: 40,
    borderRadius: RADIUS.tile,
    borderCurve: "continuous",
    overflow: "hidden",
  },
  center: { alignItems: "center", justifyContent: "center" },
});
