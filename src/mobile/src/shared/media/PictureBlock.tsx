import React, { useRef, useState } from "react";
import { StyleSheet, View, useWindowDimensions } from "react-native";
import { Image } from "expo-image";
import { ImageSquare } from "phosphor-react-native";
import { useQuery } from "@tanstack/react-query";
import { AppText } from "@shared/components/AppText";
import { isGone } from "@shared/lib/failedRead";
import { useFills } from "@shared/components/surfaceLevel";
import { Touch } from "@shared/components/Touch";
import { useOffline } from "@shared/hooks/useOffline";
import { useTheme } from "@shared/hooks/useTheme";
import { FullscreenViewer } from "@shared/media/FullscreenViewer";
import { MediaNotice } from "@shared/media/MediaNotice";
import type { MediaSource } from "@shared/media/mediaSource";
import { useNearScreen } from "@shared/media/pageScroll";
import { PHOTO_RATIO, pictureShare, ratioOf, widthForHeight } from "@shared/media/shapes";
import { fileOptions } from "@shared/media/useFile";
import { usePicture } from "@shared/media/usePicture";
import { RADIUS, SPACE } from "@theme/tokens";

// A long screenshot stays on one screen, and in a conversation others stay in sight. Full screen
// shows it larger.
const MAX_WINDOW_SHARE = { page: 0.75, message: 0.45 };

type PictureBlockProps = {
  source: MediaSource;
  name: string;
  caption?: string;
  /** What a person made of its real size, 1 for all of it. */
  scale?: number;
  density: "page" | "message";
};

/** A picture of a text in its shape from the start, and in full screen after a tap. */
export function PictureBlock({ source, name, caption, scale, density }: PictureBlockProps) {
  const T = useTheme();
  const fills = useFills();
  const centered = density === "page";
  const window = useWindowDimensions();
  const offline = useOffline();
  const box = useRef<View>(null);
  const near = useNearScreen(box);
  const file = "file" in source ? source.file : null;
  const facts = useQuery(fileOptions(file?.organizationId, file?.fileId));
  const known = !file || !facts.isPending;
  const picture = usePicture(source, facts.data?.version);
  const [open, setOpen] = useState(false);

  const { error } = facts;
  const askAgain = () => {
    if (error) void facts.refetch();
    void picture.retry();
  };

  const stored = facts.data?.metadata;
  const ratio = ratioOf(picture.size ?? stored, PHOTO_RATIO);
  // A small one would only get blurred in the width of the column.
  const ownWidth = scale === undefined ? (stored?.width ?? picture.size?.width) : undefined;
  const fitting = widthForHeight(ratio, window.height * MAX_WINDOW_SHARE[density]);
  const maxWidth = ownWidth ? Math.min(ownWidth, fitting) : fitting;

  const gone = isGone(error);
  const missing = picture.failed || gone || (offline && !known);

  return (
    <View ref={box} style={[styles.block, { width: window.width }]}>
      {missing ? (
        <MediaNotice
          icon={ImageSquare}
          name={name}
          text={gone ? "Deleted or not shared with you" : "Could not be loaded"}
          onRetry={gone ? undefined : askAgain}
        />
      ) : (
        <View
          style={[
            { width: `${pictureShare(scale, stored?.width) * 100}%`, maxWidth },
            centered ? styles.centered : styles.start,
          ]}
        >
          <Touch
            feedback="none"
            onPress={() => setOpen(true)}
            accessibilityRole="imagebutton"
            accessibilityLabel={name}
            accessibilityHint="Opens the picture in full screen"
            style={[
              styles.picture,
              { aspectRatio: ratio, backgroundColor: picture.loaded ? undefined : fills.group },
            ]}
          >
            {picture.loaded ? null : <ImageSquare size={28} color={T.textFaint} />}
            {near && known ? (
              <Image
                key={picture.imageKey}
                {...picture.image}
                style={StyleSheet.absoluteFill}
                contentFit="contain"
                transition={120}
              />
            ) : null}
          </Touch>
        </View>
      )}
      {caption && !missing ? (
        <AppText
          variant="footnote"
          tone="secondary"
          style={[styles.caption, centered && styles.centeredText]}
        >
          {caption}
        </AppText>
      ) : null}
      <FullscreenViewer
        visible={open}
        onClose={() => setOpen(false)}
        title={name}
        uri={picture.uri}
        headers={picture.headers}
        kind="image"
      />
    </View>
  );
}

const styles = StyleSheet.create({
  block: { maxWidth: "100%" },
  picture: {
    alignItems: "center",
    justifyContent: "center",
    borderRadius: RADIUS.block,
    borderCurve: "continuous",
    overflow: "hidden",
  },
  centered: { alignSelf: "center" },
  start: { alignSelf: "flex-start" },
  caption: { marginTop: SPACE.xs },
  centeredText: { textAlign: "center" },
});
