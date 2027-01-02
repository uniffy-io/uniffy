import React, { useRef, useState } from "react";
import { StyleSheet, View, useWindowDimensions } from "react-native";
import { useQuery } from "@tanstack/react-query";
import { VideoCamera } from "phosphor-react-native";
import { AppText } from "@shared/components/AppText";
import { isGone } from "@shared/lib/failedRead";
import { MediaNotice } from "@shared/media/MediaNotice";
import type { MediaSource } from "@shared/media/mediaSource";
import { useNearScreen } from "@shared/media/pageScroll";
import { seenSizes } from "@shared/media/seenSizes";
import { VIDEO_RATIO, ratioOf, widthForHeight } from "@shared/media/shapes";
import { Thumbnail } from "@shared/media/Thumbnail";
import { fileOptions } from "@shared/media/useFile";
import { usePlayback } from "@shared/media/usePlayback";
import { VideoStage } from "@shared/media/VideoStage";
import { openRoute } from "@shared/navigation/openRoute";
import { RADIUS, SPACE } from "@theme/tokens";

// A video held upright leaves room for the text around it.
const MAX_WINDOW_SHARE = { page: 0.6, message: 0.45 };

/** A video of a text. It plays in its place, and in full screen from the player. */
export function VideoBlock({
  source,
  name,
  density,
}: {
  source: MediaSource;
  name: string;
  density: "page" | "message";
}) {
  const centered = density === "page";
  const window = useWindowDimensions();
  const box = useRef<View>(null);
  const near = useNearScreen(box);
  const file = "file" in source ? source.file : null;
  const { data: facts, error } = useQuery(fileOptions(file?.organizationId, file?.fileId));
  const playing = usePlayback("video", source, { near, version: facts?.version });
  // The server does not know the shape of a video, but its first picture has it.
  const sizeKey = file ? `video:${file.fileId}` : "";
  const [size, setSize] = useState(() => seenSizes.get(sizeKey));
  const ratio = ratioOf(facts?.metadata?.width ? facts.metadata : size, VIDEO_RATIO);
  const phase = playing.state?.phase;

  return (
    <View ref={box} style={[styles.block, { width: window.width }]}>
      {isGone(error) ? (
        <MediaNotice icon={VideoCamera} name={name} text="Deleted or not shared with you" />
      ) : phase === "failed" ? (
        <MediaNotice
          icon={VideoCamera}
          name={name}
          text="Could not be loaded"
          onRetry={playing.play}
          onOnline={playing.rest}
        />
      ) : phase === "unplayable" ? (
        <MediaNotice
          icon={VideoCamera}
          name={name}
          text="Cannot play on this phone"
          action={
            file ? { label: "Open", onPress: () => openRoute(`/files/${file.fileId}`) } : undefined
          }
        />
      ) : (
        <>
          <View
            style={[
              { maxWidth: widthForHeight(ratio, window.height * MAX_WINDOW_SHARE[density]) },
              centered && styles.centered,
              styles.column,
            ]}
          >
            <View style={[styles.video, { aspectRatio: ratio }]}>
              <VideoStage
                playing={playing}
                name={name}
                duration={facts?.metadata?.durationSeconds}
                poster={
                  file && facts && near ? (
                    <Thumbnail
                      {...file}
                      version={facts.version}
                      fallback={null}
                      onSize={(seen) => {
                        seenSizes.add(sizeKey, seen);
                        setSize(seen);
                      }}
                    />
                  ) : null
                }
              />
            </View>
          </View>
          <AppText
            variant="footnote"
            tone="secondary"
            numberOfLines={2}
            style={[styles.name, centered && styles.centeredText]}
          >
            {name}
          </AppText>
        </>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  block: { maxWidth: "100%" },
  column: { width: "100%" },
  video: { borderRadius: RADIUS.block, borderCurve: "continuous", overflow: "hidden" },
  centered: { alignSelf: "center" },
  name: { marginTop: SPACE.xs },
  centeredText: { textAlign: "center" },
});
