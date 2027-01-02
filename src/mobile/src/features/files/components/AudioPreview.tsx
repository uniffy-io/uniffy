import React, { useMemo } from "react";
import { StyleSheet, View } from "react-native";
import { FileAudio } from "phosphor-react-native";
import { useTheme } from "@shared/hooks/useTheme";
import { SoundControls } from "@shared/media/SoundControls";
import { useFile } from "@shared/media/useFile";
import { usePlayback } from "@shared/media/usePlayback";
import { PreviewNotice } from "@features/files/components/PreviewNotice";
import { MIN_PREVIEW_HEIGHT } from "@features/files/usePreviewHeight";
import { GUTTER, SPACE } from "@theme/tokens";

export function AudioPreview({
  fileId,
  organizationId,
}: {
  fileId: string;
  organizationId: string;
}) {
  const T = useTheme();
  const { data: file } = useFile(fileId);
  const source = useMemo(() => ({ file: { organizationId, fileId } }), [organizationId, fileId]);
  const playing = usePlayback("audio", source, { version: file?.version });

  if (playing.state?.phase === "failed") {
    return (
      <PreviewNotice
        ext={file?.ext ?? ""}
        mimeType="audio/*"
        text="The recording could not be loaded."
        onRetry={playing.play}
        onOnline={playing.rest}
      />
    );
  }
  return (
    <View style={[styles.wrap, { backgroundColor: T.surface }]}>
      <FileAudio size={56} color={T.textDim} />
      <View style={styles.controls}>
        <SoundControls
          playing={playing}
          name={file?.filename ?? "Recording"}
          duration={file?.metadata?.durationSeconds}
          button={48}
        />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: {
    minHeight: MIN_PREVIEW_HEIGHT,
    alignItems: "center",
    justifyContent: "center",
    gap: SPACE.xxl,
    paddingHorizontal: GUTTER,
    paddingVertical: SPACE.xxl,
  },
  controls: { alignSelf: "stretch" },
});
