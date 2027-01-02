import React, { useEffect, useMemo, useState } from "react";
import { AccessibilityInfo, Platform, StyleSheet, View } from "react-native";
import { useQueryClient } from "@tanstack/react-query";
import { useAudioPlayer } from "expo-audio";
import * as Haptics from "expo-haptics";
import { Phone, PhoneSlash } from "phosphor-react-native";
import { useCall } from "@features/calls/CallContext";
import { useAuth } from "@core/providers/AuthContext";
import { useRingInvites, dismissRingInvite } from "@features/calls/useCallsState";
import { useRingtoneEnabled } from "@features/calls/callPrefs";
import { callsApi } from "@features/calls/callsApi";
import type { RingInvite } from "@features/calls/callsSerializer";
import { AppText } from "@shared/components/AppText";
import { Avatar } from "@shared/components/Avatar";
import { playback } from "@shared/media/players";
import { SPACE } from "@theme/tokens";
import { CallTopCard, CallTopStack } from "@features/calls/components/CallTopCard";
import { ControlButton } from "@features/calls/components/ControlButton";

const HAPTIC_PULSE_MS = 2000;

export function IncomingCallBanner() {
  const queryClient = useQueryClient();
  const { organizationId } = useAuth();
  const { session, available, openPrejoin } = useCall();
  const invites = useRingInvites();
  const [ringtoneEnabled] = useRingtoneEnabled();
  const [nowSeconds, setNowSeconds] = useState(() => Math.floor(Date.now() / 1000));

  const player = useAudioPlayer(require("../../../../assets/sounds/ringtone.wav"));

  const live = useMemo(
    () => invites.filter((invite) => invite.expiresAtSeconds > nowSeconds),
    [invites, nowSeconds],
  );

  useEffect(() => {
    if (invites.length === 0) return;
    const timer = setInterval(() => setNowSeconds(Math.floor(Date.now() / 1000)), 1000);
    return () => clearInterval(timer);
  }, [invites.length]);

  // Prune expired invites from the cache so counts stay honest.
  useEffect(() => {
    if (!organizationId) return;
    for (const invite of invites) {
      if (invite.expiresAtSeconds <= nowSeconds) {
        dismissRingInvite(queryClient, organizationId, invite.callId);
      }
    }
  }, [invites, nowSeconds, organizationId, queryClient]);

  const incomingName = live[0]?.callerName;
  useEffect(() => {
    if (incomingName && session.status === "idle")
      AccessibilityInfo.announceForAccessibility(`Incoming call from ${incomingName}.`);
  }, [incomingName, session.status]);

  const talks = session.status !== "idle";
  useEffect(() => {
    if (live.length > 0 || talks) playback.pause();
  }, [live.length, talks]);

  const shouldRing = live.length > 0 && session.status === "idle" && ringtoneEnabled && available;

  useEffect(() => {
    if (!shouldRing) {
      player.pause();
      return;
    }
    // expo-audio's AudioPlayer is a mutable native handle; `loop` has no
    // constructor option, so assigning the property is the intended API.
    // eslint-disable-next-line react/react-compiler
    player.loop = true;
    void player.seekTo(0);
    player.play();
    const haptic =
      Platform.OS === "web"
        ? null
        : setInterval(() => {
            Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning).catch(() => {});
          }, HAPTIC_PULSE_MS);
    return () => {
      player.pause();
      if (haptic) clearInterval(haptic);
    };
  }, [shouldRing, player]);

  const decline = (invite: RingInvite) => {
    if (organizationId) {
      dismissRingInvite(queryClient, organizationId, invite.callId);
      callsApi.declineCall({ organizationId, callId: invite.callId }).catch(() => {});
    }
  };

  const accept = (invite: RingInvite) => {
    if (organizationId) dismissRingInvite(queryClient, organizationId, invite.callId);
    openPrejoin({
      channelId: invite.channelId,
      channelName: invite.channelName,
      callId: invite.callId,
    });
  };

  if (!available || live.length === 0) return null;

  return (
    <CallTopStack>
      {live.map((invite) => (
        <CallTopCard key={invite.callId} style={styles.card}>
          <Avatar
            name={invite.callerName}
            avatarUrl={invite.callerAvatarUrl ?? undefined}
            size={44}
          />
          <View style={styles.labels}>
            <AppText variant="headline" numberOfLines={1}>
              {invite.callerName}
            </AppText>
            <AppText variant="subhead" tone="secondary" numberOfLines={1}>
              {invite.callType === "DIRECT" ? "Incoming call" : `Call in ${invite.channelName}`}
            </AppText>
          </View>
          <ControlButton
            icon={PhoneSlash}
            tone="danger"
            size={44}
            label="Decline call"
            onPress={() => decline(invite)}
          />
          <ControlButton
            icon={Phone}
            tone="success"
            size={44}
            label="Accept call"
            onPress={() => accept(invite)}
          />
        </CallTopCard>
      ))}
    </CallTopStack>
  );
}

const styles = StyleSheet.create({
  card: { flexDirection: "row", alignItems: "center", gap: SPACE.md },
  labels: { flex: 1, minWidth: 0 },
});
