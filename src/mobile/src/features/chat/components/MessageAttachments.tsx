import React from "react";
import { StyleSheet, View } from "react-native";
import { Image } from "expo-image";
import { router } from "expo-router";
import { FileText, FileAudio, FileVideo, FileZip, File as FileIcon } from "phosphor-react-native";
import { AppText } from "@shared/components/AppText";
import { IconTile } from "@shared/components/IconTile";
import { SurfaceLevelContext, useFills } from "@shared/components/surfaceLevel";
import { Touch } from "@shared/components/Touch";
import { SPACE } from "@theme/tokens";
import { assetAuthHeaders } from "@core/auth/assetAuth";
import { buildFileUrl } from "@shared/media/fileUrls";
import { formatSize } from "@shared/media/serializedFile";
import type { SerializedAttachment } from "@features/chat/chatSerializer";

const MAX_GRID_IMAGES = 4;

function fileIconFor(mimeType: string) {
  if (mimeType.startsWith("audio/")) return FileAudio;
  if (mimeType.startsWith("video/")) return FileVideo;
  if (mimeType.includes("zip") || mimeType.includes("compressed")) return FileZip;
  if (mimeType.startsWith("text/") || mimeType.includes("pdf") || mimeType.includes("document")) {
    return FileText;
  }
  return FileIcon;
}

function openFile(fileId: string) {
  router.push(`/files/${fileId}` as never);
}

export function MessageAttachments({
  attachments,
  organizationId,
}: {
  attachments: SerializedAttachment[];
  organizationId: string;
}) {
  const fills = useFills();
  const images = attachments.filter((a) => a.mimeType.startsWith("image/"));
  const others = attachments.filter((a) => !a.mimeType.startsWith("image/"));
  const authHeaders = assetAuthHeaders();

  const visibleImages = images.slice(0, MAX_GRID_IMAGES);
  const overflow = images.length - visibleImages.length;
  const single = visibleImages.length === 1;

  return (
    <View style={styles.wrap}>
      {visibleImages.length > 0 ? (
        <View style={styles.grid}>
          {visibleImages.map((img, i) => {
            const covered = overflow > 0 && i === visibleImages.length - 1;
            return (
              <Touch
                key={img.id}
                style={single ? styles.singleCell : styles.gridCell}
                onPress={() => openFile(img.fileId)}
                accessibilityRole="imagebutton"
                accessibilityLabel={covered ? `${img.filename}, ${overflow} more` : img.filename}
              >
                <Image
                  cachePolicy="memory"
                  source={{ uri: buildFileUrl(organizationId, img.fileId), headers: authHeaders }}
                  style={[styles.image, { backgroundColor: fills.group }]}
                  contentFit="cover"
                  transition={120}
                />
                {covered ? (
                  <View style={styles.overflowScrim}>
                    <AppText variant="title3" style={styles.overflowText}>
                      +{overflow}
                    </AppText>
                  </View>
                ) : null}
              </Touch>
            );
          })}
        </View>
      ) : null}

      {others.map((att) => (
        <Touch
          key={att.id}
          style={[styles.fileCard, { backgroundColor: fills.group }]}
          onPress={() => openFile(att.fileId)}
          accessibilityLabel={`${att.filename}, ${formatSize(att.sizeBytes)}`}
          accessibilityHint="Opens the file"
        >
          <SurfaceLevelContext.Provider value={fills.groupLevel}>
            <IconTile icon={fileIconFor(att.mimeType)} />
          </SurfaceLevelContext.Provider>
          <View style={styles.fileMeta}>
            <AppText variant="subhead" weight="semibold" numberOfLines={1}>
              {att.filename}
            </AppText>
            <AppText variant="footnote" tone="secondary" numberOfLines={1}>
              {formatSize(att.sizeBytes)}
            </AppText>
          </View>
        </Touch>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { gap: SPACE.sm, marginTop: SPACE.sm },
  grid: { flexDirection: "row", flexWrap: "wrap", gap: SPACE.xs, maxWidth: 304 },
  singleCell: { width: 264, height: 198 },
  gridCell: { width: 130, height: 108 },
  image: { width: "100%", height: "100%", borderRadius: 14 },
  overflowScrim: {
    ...StyleSheet.absoluteFill,
    backgroundColor: "rgba(0,0,0,0.5)",
    borderRadius: 14,
    alignItems: "center",
    justifyContent: "center",
  },
  overflowText: { color: "#ffffff" },
  fileCard: {
    flexDirection: "row",
    alignItems: "center",
    gap: SPACE.md,
    padding: SPACE.md,
    borderRadius: 16,
    borderCurve: "continuous",
    width: 280,
    maxWidth: "100%",
  },
  fileMeta: { flex: 1, minWidth: 0 },
});
