import React from "react";
import { ScrollView, StyleSheet, View } from "react-native";
import { Image } from "expo-image";
import { File as FileIcon, X } from "phosphor-react-native";
import { AppText } from "@shared/components/AppText";
import { useFills } from "@shared/components/surfaceLevel";
import { Touch } from "@shared/components/Touch";
import { useTheme } from "@shared/hooks/useTheme";
import { withAlpha } from "@theme/colorUtils";
import { SPACE } from "@theme/tokens";
import { CHROME_MAX_FONT_SCALE } from "@theme/typography";
import type { PendingAttachment } from "@features/chat/useComposerAttachments";

const TILE = 56;
const REMOVE = 24;

function stateOf({ error, fileId, progress }: PendingAttachment): string {
  return error ? "Failed" : fileId ? "Ready" : `${progress}%`;
}

/** Files that go out with the next message. */
export function ComposerAttachments({
  attachments,
  onRemove,
}: {
  attachments: PendingAttachment[];
  onRemove?: (localId: string) => void;
}) {
  const T = useTheme();
  const { control } = useFills();
  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      style={styles.scroll}
      contentContainerStyle={styles.content}
      keyboardShouldPersistTaps="handled"
    >
      {attachments.map((attachment) => {
        const isImage = attachment.mimeType.startsWith("image/");
        const waiting = !attachment.fileId;
        const state = stateOf(attachment);
        return (
          <View
            key={attachment.localId}
            accessible={false}
            style={[styles.tile, { backgroundColor: control }, !isImage && styles.file]}
          >
            {isImage ? (
              <Image
                source={{ uri: attachment.uri }}
                style={styles.image}
                contentFit="cover"
                cachePolicy="memory"
                accessibilityLabel={`${attachment.filename}, ${state}`}
              />
            ) : (
              <>
                <FileIcon size={24} color={T.textDim} />
                <View style={styles.info}>
                  <AppText
                    variant="caption"
                    numberOfLines={1}
                    maxFontSizeMultiplier={CHROME_MAX_FONT_SCALE}
                  >
                    {attachment.filename}
                  </AppText>
                  <AppText
                    variant="caption"
                    weight="regular"
                    tone={attachment.error ? "danger" : "secondary"}
                    maxFontSizeMultiplier={CHROME_MAX_FONT_SCALE}
                  >
                    {state}
                  </AppText>
                </View>
              </>
            )}
            {isImage && waiting ? (
              <View
                pointerEvents="none"
                style={[styles.image, styles.cover, { backgroundColor: withAlpha(T.pageBg, 0.7) }]}
              >
                <AppText
                  variant="caption"
                  weight="semibold"
                  tone={attachment.error ? "danger" : "primary"}
                  maxFontSizeMultiplier={1}
                >
                  {state}
                </AppText>
              </View>
            ) : null}
            <Touch
              onPress={() => onRemove?.(attachment.localId)}
              hitSlop={10}
              accessibilityLabel={`Remove ${attachment.filename}`}
              style={[styles.remove, { backgroundColor: T.text }]}
            >
              <X size={14} color={T.pageBg} weight="bold" />
            </Touch>
          </View>
        );
      })}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  scroll: { flexGrow: 0 },
  // The remove button stands out over the corner of a tile.
  content: { gap: SPACE.md, padding: SPACE.sm, paddingRight: SPACE.lg },
  tile: { width: TILE, height: TILE, borderRadius: 14, borderCurve: "continuous" },
  file: {
    width: 176,
    flexDirection: "row",
    alignItems: "center",
    gap: SPACE.sm,
    paddingLeft: SPACE.md,
    paddingRight: SPACE.lg,
  },
  image: { width: TILE, height: TILE, borderRadius: 14 },
  cover: { ...StyleSheet.absoluteFill, alignItems: "center", justifyContent: "center" },
  info: { flex: 1, minWidth: 0 },
  remove: {
    position: "absolute",
    top: -8,
    right: -8,
    width: REMOVE,
    height: REMOVE,
    borderRadius: REMOVE / 2,
    alignItems: "center",
    justifyContent: "center",
  },
});
