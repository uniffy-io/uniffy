import React from "react";
import { ActivityIndicator, StyleSheet, View } from "react-native";
import { VideoView } from "expo-video";
import { Play } from "phosphor-react-native";
import { AppText } from "@shared/components/AppText";
import { Touch } from "@shared/components/Touch";
import { formatDuration } from "@shared/media/formatDuration";
import type { Playing } from "@shared/media/usePlayback";
import { SPACE } from "@theme/tokens";
import { CHROME_MAX_FONT_SCALE } from "@theme/typography";

const BUTTON = 60;

/** A video in the size of its parent: its first picture with a button, then the player. */
export function VideoStage({
  playing,
  name,
  duration,
  poster,
}: {
  playing: Playing;
  name: string;
  /** In seconds, as far as it is known. */
  duration?: number;
  poster?: React.ReactNode;
}) {
  const { state, play } = playing;
  const view = state?.view;
  return (
    <View style={styles.stage}>
      {view ? (
        <VideoView
          player={view}
          style={StyleSheet.absoluteFill}
          nativeControls
          contentFit="contain"
          fullscreenOptions={{ enable: true }}
          // The other kind of surface ignores round corners and lags behind a scrolling page.
          surfaceType="textureView"
        />
      ) : null}
      {state?.phase === "ready" ? null : (
        <View style={[StyleSheet.absoluteFill, styles.center]}>
          {poster}
          <View style={[StyleSheet.absoluteFill, styles.scrim]} />
          {state ? (
            <View style={styles.waiting}>
              <ActivityIndicator color="white" accessibilityLabel={`Loading ${name}`} />
              {state.phase === "preparing" ? (
                <AppText variant="subhead" style={styles.words}>
                  Preparing this video. Longer videos can take a few minutes.
                </AppText>
              ) : null}
            </View>
          ) : (
            <Touch
              feedback="fade"
              onPress={play}
              accessibilityLabel={`Play ${name}`}
              style={[StyleSheet.absoluteFill, styles.center]}
            >
              <View style={styles.button}>
                <Play size={26} color="white" weight="fill" />
              </View>
              {duration ? (
                <View style={styles.length}>
                  <AppText
                    variant="caption"
                    maxFontSizeMultiplier={CHROME_MAX_FONT_SCALE}
                    style={styles.lengthText}
                  >
                    {formatDuration(duration)}
                  </AppText>
                </View>
              ) : null}
            </Touch>
          )}
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  // Black in both themes, like every player.
  stage: { flex: 1, backgroundColor: "black" },
  center: { alignItems: "center", justifyContent: "center" },
  scrim: { backgroundColor: "rgba(0,0,0,0.25)" },
  waiting: { alignItems: "center", gap: SPACE.md, paddingHorizontal: SPACE.xxl },
  words: { color: "white", textAlign: "center" },
  button: {
    width: BUTTON,
    height: BUTTON,
    borderRadius: BUTTON / 2,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "rgba(0,0,0,0.6)",
  },
  length: {
    position: "absolute",
    right: SPACE.sm,
    bottom: SPACE.sm,
    paddingHorizontal: SPACE.sm,
    paddingVertical: SPACE.xxs,
    borderRadius: 6,
    backgroundColor: "rgba(0,0,0,0.6)",
  },
  lengthText: { color: "white", fontVariant: ["tabular-nums"] },
});
