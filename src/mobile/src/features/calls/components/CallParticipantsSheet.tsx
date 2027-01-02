import React from "react";
import { StyleSheet, View } from "react-native";
import { MicrophoneSlash, MonitorArrowUp, VideoCamera } from "phosphor-react-native";
import type { Participant } from "livekit-client";
import { useParticipantActions } from "@features/calls/useParticipantActions";
import { participantLabel } from "@features/calls/components/ParticipantTile";
import { CallSheetFeedback } from "@features/calls/components/CallSheetFeedback";
import { loadLivekitClient } from "@features/calls/livekit";
import { AppText } from "@shared/components/AppText";
import { Avatar } from "@shared/components/Avatar";
import { BottomSheet } from "@shared/components/BottomSheet";
import { HEADER_ICONS } from "@shared/components/headerIcons";
import { SheetHeader } from "@shared/components/SheetHeader";
import { SheetRow } from "@shared/components/SheetRow";
import { SheetScroll } from "@shared/components/SheetScroll";
import { useTheme } from "@shared/hooks/useTheme";
import { GUTTER, SPACE } from "@theme/tokens";

const livekit = loadLivekitClient();

/**
 * The discoverable route to the host actions. Long-pressing a tile does the same
 * thing, but a long press on a video tile is not something a screen reader, or a
 * first-time user, will ever find.
 */
export function CallParticipantsSheet({
  visible,
  onClose,
  participants,
  canModerate,
}: {
  visible: boolean;
  onClose: () => void;
  participants: Participant[];
  canModerate: boolean;
}) {
  // Reads mutable livekit state (mute flags, publications) during render; opt
  // out of React Compiler memoization or a row never follows a mute or a share.
  "use no memo";
  const T = useTheme();
  const { prompt: promptHostActions, pending } = useParticipantActions(canModerate);

  return (
    <BottomSheet visible={visible} onClose={onClose}>
      <SheetHeader
        title="In this call"
        subtitle={`${participants.length} ${participants.length === 1 ? "person" : "people"}`}
      />
      <CallSheetFeedback />
      <SheetScroll style={styles.list}>
        {participants.map((participant) => {
          const name = participantLabel(participant);
          const muted = participant.isMicrophoneEnabled === false;
          const sharing =
            !!livekit && !!participant.getTrackPublication(livekit.Track.Source.ScreenShare)?.track;
          const actionable = canModerate && !participant.isLocal && pending === null;
          const state = [
            muted ? "Muted" : "Microphone on",
            participant.isSpeaking ? "speaking" : null,
            sharing ? "sharing screen" : null,
          ]
            .filter(Boolean)
            .join(", ");
          return (
            <SheetRow
              key={participant.identity}
              leading={<Avatar name={name} size={40} />}
              title={participant.isLocal ? `${name} (you)` : name}
              subtitle={state}
              accessibilityHint={actionable ? "Opens the host actions" : undefined}
              trailing={
                <View style={styles.badges}>
                  {muted ? <MicrophoneSlash size={20} color={T.textDim} /> : null}
                  {participant.isCameraEnabled ? <VideoCamera size={20} color={T.textDim} /> : null}
                  {sharing ? <MonitorArrowUp size={20} color={T.accentText} /> : null}
                  {actionable ? <HEADER_ICONS.more.Icon size={24} color={T.text} /> : null}
                </View>
              }
              onPress={() => {
                if (actionable) promptHostActions(participant);
              }}
            />
          );
        })}
        {participants.length === 0 ? (
          <AppText variant="callout" tone="secondary" style={styles.empty}>
            Nobody is here yet.
          </AppText>
        ) : null}
      </SheetScroll>
    </BottomSheet>
  );
}

const styles = StyleSheet.create({
  list: { maxHeight: 420 },
  badges: { flexDirection: "row", alignItems: "center", gap: SPACE.sm },
  empty: { paddingHorizontal: GUTTER, paddingBottom: SPACE.lg },
});
