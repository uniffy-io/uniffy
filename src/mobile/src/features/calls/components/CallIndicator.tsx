import React, { useEffect, useMemo, useState } from "react";
import { StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Phone, PhoneDisconnect } from "phosphor-react-native";
import { AppText } from "@shared/components/AppText";
import { Touch } from "@shared/components/Touch";
import { useTheme } from "@shared/hooks/useTheme";
import { floatingGap } from "@shared/navigation/barInsets";
import { inkOn } from "@theme/contrast";
import { SPACE } from "@theme/tokens";
import { CHROME_MAX_FONT_SCALE } from "@theme/typography";
import { useCall } from "@features/calls/CallContext";
import { formatCallDuration } from "@features/calls/callsSerializer";
import { MediaButtons } from "@features/calls/components/CallControls";
import { ControlButton } from "@features/calls/components/ControlButton";
import { useChannels } from "@features/chat/useChat";

const HEIGHT = 52;

export function callStripHeight(bottomInset: number): number {
  return HEIGHT + floatingGap(bottomInset);
}

/**
 * Strip below every screen while a call runs minimized, so nothing covers it. A tap opens the call
 * screen again.
 */
export function CallIndicator() {
  const T = useTheme();
  const { bottom } = useSafeAreaInsets();
  const { session, minimized, setMinimized, leaveCall } = useCall();
  const { channels } = useChannels();
  const [nowMs, setNowMs] = useState(() => Date.now());

  const visible =
    minimized &&
    (session.status === "connecting" ||
      session.status === "connected" ||
      session.status === "reconnecting");

  useEffect(() => {
    if (!visible) return;
    const timer = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [visible]);

  const title = useMemo(() => {
    const channel = channels.find((c) => c.id === session.channelId);
    return channel ? channel.customName || channel.name || "Live call" : "Live call";
  }, [channels, session.channelId]);

  if (!visible) return null;

  const status =
    session.status === "connecting"
      ? "Connecting"
      : session.status === "reconnecting"
        ? "Reconnecting"
        : formatCallDuration(nowMs - session.connectedAtMs);

  return (
    <View style={[styles.wrap, { height: callStripHeight(bottom) }]}>
      <View style={[styles.strip, { backgroundColor: T.surfaceHover }]}>
        <Touch
          style={styles.open}
          onPress={() => setMinimized(false)}
          accessibilityRole="button"
          accessibilityLabel={`Return to call in ${title}, ${status}`}
        >
          <View style={[styles.mark, { backgroundColor: T.success }]}>
            <Phone size={18} color={inkOn(T.success)} weight="fill" />
          </View>
          <View style={styles.text}>
            <AppText
              variant="subhead"
              weight="semibold"
              numberOfLines={1}
              maxFontSizeMultiplier={CHROME_MAX_FONT_SCALE}
            >
              {title}
            </AppText>
            <AppText
              variant="caption"
              tone="success"
              numberOfLines={1}
              maxFontSizeMultiplier={CHROME_MAX_FONT_SCALE}
              style={styles.time}
            >
              {status}
            </AppText>
          </View>
        </Touch>
        {/* Mute, camera and hang up without expanding - the moment you most want a
            mute button is the moment the call is out of the way. */}
        <MediaButtons bare />
        <ControlButton
          icon={PhoneDisconnect}
          tone="danger"
          size={36}
          label="Leave call"
          onPress={() => void leaveCall()}
        />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { paddingHorizontal: SPACE.md },
  strip: {
    height: HEIGHT,
    flexDirection: "row",
    alignItems: "center",
    paddingRight: SPACE.sm,
    borderRadius: HEIGHT / 2,
    borderCurve: "continuous",
  },
  open: {
    flex: 1,
    alignSelf: "stretch",
    flexDirection: "row",
    alignItems: "center",
    gap: SPACE.md,
    paddingLeft: SPACE.sm,
  },
  mark: {
    width: 36,
    height: 36,
    borderRadius: 18,
    alignItems: "center",
    justifyContent: "center",
  },
  text: { flex: 1, minWidth: 0 },
  time: { fontVariant: ["tabular-nums"] },
});
