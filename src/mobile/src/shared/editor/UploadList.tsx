import React from "react";
import { ScrollView, StyleSheet, View } from "react-native";
import { Image } from "expo-image";
import { ArrowClockwise, X } from "phosphor-react-native";
import { AnnouncedText } from "@shared/components/AnnouncedText";
import { AppText } from "@shared/components/AppText";
import { IconButton } from "@shared/components/IconButton";
import { IconTile } from "@shared/components/IconTile";
import { ProgressBar } from "@shared/components/ProgressBar";
import { SurfaceLevelContext, useFills } from "@shared/components/surfaceLevel";
import { useTheme } from "@shared/hooks/useTheme";
import { fileExtension } from "@shared/lib/fileExtension";
import { fileKind } from "@shared/files/fileKinds";
import type { FileUpload } from "@shared/editor/useUploads";
import { RADIUS, SPACE } from "@theme/tokens";
import { TYPE } from "@theme/typography";

const TILE = 36;
const ROW = 60;
const ROWS_SHOWN = 2.5;

/** The files on their way into the text, right above the tools of the editor. */
export function UploadList({
  uploads,
  onRetry,
  onCancel,
  roomBelow,
}: {
  uploads: readonly FileUpload[];
  onRetry: (id: string) => void;
  onCancel: (id: string) => void;
  /** Room for tools that float over the end of the page. */
  roomBelow: number;
}) {
  const fills = useFills();
  if (uploads.length === 0) return null;
  return (
    <View
      style={[styles.card, { backgroundColor: fills.group, marginBottom: roomBelow || SPACE.sm }]}
      testID="uploads"
    >
      <SurfaceLevelContext.Provider value={fills.groupLevel}>
        <ScrollView style={styles.list} keyboardShouldPersistTaps="always">
          {uploads.map((upload) => (
            <UploadRow key={upload.id} upload={upload} onRetry={onRetry} onCancel={onCancel} />
          ))}
        </ScrollView>
      </SurfaceLevelContext.Provider>
    </View>
  );
}

function wordsFor({ state, percent }: FileUpload): string {
  if (state === "waiting") return "Waiting";
  if (percent === 100) return "Almost done";
  return percent > 0 ? `Uploading, ${percent}%` : "Uploading";
}

function UploadRow({
  upload,
  onRetry,
  onCancel,
}: {
  upload: FileUpload;
  onRetry: (id: string) => void;
  onCancel: (id: string) => void;
}) {
  const T = useTheme();
  const { id, name, uri, mimeType, state, percent, error } = upload;
  const failed = state === "failed";
  return (
    <View style={styles.row}>
      {mimeType.startsWith("image/") ? (
        <Image source={{ uri }} style={styles.picture} contentFit="cover" cachePolicy="memory" />
      ) : (
        <IconTile icon={fileKind(fileExtension(name), mimeType).icon} size={TILE} />
      )}
      <View style={styles.texts}>
        <AppText variant="subhead" numberOfLines={1} ellipsizeMode="middle">
          {name}
        </AppText>
        {failed ? (
          <AnnouncedText style={[TYPE.footnote, { color: T.red }]}>{error ?? ""}</AnnouncedText>
        ) : (
          <>
            <AppText variant="footnote" tone="secondary" numberOfLines={1}>
              {wordsFor(upload)}
            </AppText>
            <ProgressBar percent={percent} tone="accent" style={styles.bar} />
          </>
        )}
      </View>
      {failed ? (
        <IconButton
          icon={ArrowClockwise}
          label={`Try again, ${name}`}
          onPress={() => onRetry(id)}
        />
      ) : null}
      <IconButton
        icon={X}
        tone="secondary"
        label={failed ? `Remove ${name}` : `Cancel the upload of ${name}`}
        onPress={() => onCancel(id)}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    marginHorizontal: SPACE.sm,
    borderRadius: RADIUS.menu,
    borderCurve: "continuous",
    overflow: "hidden",
  },
  list: { flexGrow: 0, maxHeight: ROW * ROWS_SHOWN },
  row: {
    flexDirection: "row",
    alignItems: "center",
    minHeight: ROW,
    paddingLeft: SPACE.md,
    paddingVertical: SPACE.sm,
  },
  picture: { width: TILE, height: TILE, borderRadius: RADIUS.tile },
  texts: { flex: 1, minWidth: 0, marginLeft: SPACE.md },
  bar: { marginTop: SPACE.xs },
});
