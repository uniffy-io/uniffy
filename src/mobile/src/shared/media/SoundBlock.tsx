import React, { useRef } from "react";
import { StyleSheet, View, useWindowDimensions } from "react-native";
import { useQuery } from "@tanstack/react-query";
import { MusicNotes } from "phosphor-react-native";
import { AppText } from "@shared/components/AppText";
import { isGone } from "@shared/lib/failedRead";
import { useFills } from "@shared/components/surfaceLevel";
import { MediaNotice } from "@shared/media/MediaNotice";
import type { MediaSource } from "@shared/media/mediaSource";
import { useNearScreen } from "@shared/media/pageScroll";
import { SoundControls } from "@shared/media/SoundControls";
import { fileOptions } from "@shared/media/useFile";
import { usePlayback } from "@shared/media/usePlayback";
import { RADIUS, SPACE } from "@theme/tokens";

/** A recording or a song of a text. */
export function SoundBlock({ source, name }: { source: MediaSource; name: string }) {
  const fills = useFills();
  const window = useWindowDimensions();
  const box = useRef<View>(null);
  const near = useNearScreen(box);
  const file = "file" in source ? source.file : null;
  const { data: facts, error } = useQuery(fileOptions(file?.organizationId, file?.fileId));
  const playing = usePlayback("audio", source, { near, version: facts?.version });

  return (
    <View ref={box} style={[styles.block, { width: window.width }]}>
      {isGone(error) ? (
        <MediaNotice icon={MusicNotes} name={name} text="Deleted or not shared with you" />
      ) : playing.state?.phase === "failed" ? (
        <MediaNotice
          icon={MusicNotes}
          name={name}
          text="Could not be loaded"
          onRetry={playing.play}
          onOnline={playing.rest}
        />
      ) : (
        <View style={[styles.card, { backgroundColor: fills.group }]}>
          <SoundControls
            playing={playing}
            name={name}
            duration={facts?.metadata?.durationSeconds}
          />
          <AppText variant="footnote" tone="secondary" numberOfLines={2}>
            {name}
          </AppText>
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  block: { maxWidth: "100%" },
  card: {
    paddingHorizontal: SPACE.md,
    paddingTop: SPACE.xs,
    paddingBottom: SPACE.sm,
    borderRadius: RADIUS.block,
    borderCurve: "continuous",
  },
});
