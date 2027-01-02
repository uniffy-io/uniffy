import React, { useMemo } from "react";
import { View } from "react-native";
import { Thumbnail } from "@shared/media/Thumbnail";
import { useFile } from "@shared/media/useFile";
import { usePlayback } from "@shared/media/usePlayback";
import { useVideoRatio } from "@shared/media/useVideoRatio";
import { VideoStage } from "@shared/media/VideoStage";
import { PreviewNotice } from "@features/files/components/PreviewNotice";
import { usePreviewHeight } from "@features/files/usePreviewHeight";

export function VideoPreview({
  fileId,
  organizationId,
}: {
  fileId: string;
  organizationId: string;
}) {
  const { data: file } = useFile(fileId);
  const source = useMemo(() => ({ file: { organizationId, fileId } }), [organizationId, fileId]);
  const playing = usePlayback("video", source, { version: file?.version });
  const { ratio, onSize } = useVideoRatio(fileId, file?.metadata);
  const height = usePreviewHeight(ratio);
  const phase = playing.state?.phase;
  const ext = file?.ext ?? "";

  if (phase === "failed") {
    return (
      <PreviewNotice
        ext={ext}
        mimeType="video/*"
        text="The video could not be loaded. Check your connection and access."
        onRetry={playing.play}
        onOnline={playing.rest}
      />
    );
  }
  if (phase === "unplayable") {
    return (
      <PreviewNotice
        ext={ext}
        mimeType="video/*"
        text="This video cannot play here. Download it to watch."
      />
    );
  }
  return (
    <View style={{ height }}>
      <VideoStage
        playing={playing}
        name={file?.filename ?? "video"}
        duration={file?.metadata?.durationSeconds}
        poster={
          file ? (
            <Thumbnail {...source.file} version={file.version} fallback={null} onSize={onSize} />
          ) : null
        }
      />
    </View>
  );
}
