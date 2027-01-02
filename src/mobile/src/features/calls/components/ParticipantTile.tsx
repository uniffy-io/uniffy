import React from "react";
import { StyleSheet, View, type StyleProp, type ViewStyle } from "react-native";
import { MicrophoneSlash, CellSignalLow } from "phosphor-react-native";
import type { Participant, Track } from "livekit-client";
import { AppText } from "@shared/components/AppText";
import { Avatar } from "@shared/components/Avatar";
import { loadLivekitClient, VideoTrackView } from "@features/calls/livekit";
import { useCall } from "@features/calls/CallContext";
import { identityUserId } from "@features/calls/callsSerializer";
import { useTheme } from "@shared/hooks/useTheme";
import { perPlatform } from "@theme/platform";
import { CHROME_MAX_FONT_SCALE } from "@theme/typography";

const livekit = loadLivekitClient();

/** Same corner for every tile, so the small ones do not turn into pills. */
const RADIUS = perPlatform({ ios: 20, android: 16 });
const COMPACT_RADIUS = 14;

export function participantLabel(participant: Participant): string {
  return participant.name || identityUserId(participant.identity);
}

export function ParticipantTile({
  participant,
  source,
  style,
  compact = false,
  selected = false,
  fit,
}: {
  participant: Participant;
  source?: Track.Source;
  style?: StyleProp<ViewStyle>;
  compact?: boolean;
  /** This one is on the stage. */
  selected?: boolean;
  /** Overrides the default crop; the local view honours the camera-fit preference. */
  fit?: "cover" | "contain";
}) {
  // Reads mutable livekit state (publications, mute flags, speaking) during
  // render; opt out of React Compiler memoization or the tile never updates.
  "use no memo";
  const T = useTheme();
  const { session } = useCall();
  // Participants only exist on clients where livekit loads.
  if (!livekit) return null;
  const trackSource = source ?? livekit.Track.Source.Camera;
  const publication = participant.getTrackPublication(trackSource);
  const hasVideo =
    !!publication?.track &&
    !publication.isMuted &&
    (participant.isLocal || publication.isSubscribed);
  const isScreen = trackSource === livekit.Track.Source.ScreenShare;
  const speaking = participant.isSpeaking && !isScreen;
  const micMuted = !isScreen && participant.isMicrophoneEnabled === false;
  const poorConnection = participant.connectionQuality === livekit.ConnectionQuality.Poor;
  const name = participantLabel(participant);
  const who = participant.isLocal ? "You" : name;
  const state = [
    isScreen ? "sharing screen" : null,
    !isScreen && !hasVideo ? "camera off" : null,
    micMuted ? "muted" : null,
    poorConnection ? "poor connection" : null,
  ].filter(Boolean);

  return (
    <View
      accessible
      accessibilityLabel={state.length > 0 ? `${who}, ${state.join(", ")}` : who}
      style={[
        styles.tile,
        {
          // A small tile may lie on a big one.
          backgroundColor: compact ? T.surfaceHover : T.surface,
          borderRadius: compact ? COMPACT_RADIUS : RADIUS,
        },
        style,
      ]}
    >
      {hasVideo && publication ? (
        <VideoTrackView
          // Flipping the local camera restarts the track but does not repaint the
          // native view; re-key on the facing direction so it remounts onto the
          // fresh track instead of freezing on the last front-camera frame.
          key={participant.isLocal && !isScreen ? session.cameraFacing : undefined}
          trackRef={{ participant, publication, source: trackSource }}
          style={styles.video}
          // Camera fills its tile; only a shared screen is letterboxed so no
          // content is cropped away.
          objectFit={fit ?? (isScreen ? "contain" : "cover")}
          // Only the front (selfie) camera is mirrored; the back camera shows the
          // world the right way round.
          mirror={participant.isLocal && !isScreen && session.cameraFacing === "user"}
        />
      ) : (
        <View style={[styles.avatarWrap, compact && styles.avatarWrapCompact]}>
          <Avatar name={name} size={compact ? 36 : 72} />
        </View>
      )}
      <View
        style={styles.badgeRow}
        pointerEvents="none"
        importantForAccessibility="no-hide-descendants"
      >
        {micMuted ? (
          <View style={styles.sign}>
            <MicrophoneSlash size={compact ? 12 : 16} color="#ffffff" weight="fill" />
          </View>
        ) : null}
        <AppText
          variant={compact ? "micro" : "footnote"}
          weight="medium"
          maxFontSizeMultiplier={CHROME_MAX_FONT_SCALE}
          style={styles.name}
          numberOfLines={1}
        >
          {participant.isLocal ? "You" : name}
        </AppText>
        {poorConnection ? (
          <View style={styles.sign}>
            <CellSignalLow size={compact ? 12 : 16} color="#ffb3ae" weight="fill" />
          </View>
        ) : null}
      </View>
      {speaking || selected ? (
        // Drawn over the video, so the picture does not jump each time somebody speaks.
        <View
          pointerEvents="none"
          style={[
            StyleSheet.absoluteFill,
            styles.ring,
            {
              borderColor: speaking ? T.success : T.accent,
              borderRadius: compact ? COMPACT_RADIUS : RADIUS,
            },
          ]}
        />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  tile: { borderCurve: "continuous", overflow: "hidden", justifyContent: "center" },
  ring: { borderWidth: 3, borderCurve: "continuous" },
  video: { ...StyleSheet.absoluteFill },
  avatarWrap: { flex: 1, alignItems: "center", justifyContent: "center" },
  // Leaves the face free of the name below it.
  avatarWrapCompact: { paddingBottom: 20 },
  badgeRow: {
    position: "absolute",
    left: 8,
    bottom: 8,
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    backgroundColor: "rgba(0,0,0,0.5)",
    borderRadius: 12,
    paddingHorizontal: 8,
    paddingVertical: 3,
    maxWidth: "85%",
  },
  name: { color: "#ffffff", flexShrink: 1 },
  sign: { flexShrink: 0 },
});
