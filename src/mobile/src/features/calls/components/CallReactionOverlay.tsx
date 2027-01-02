import { useEffect, useState } from "react";
import { StyleSheet, View } from "react-native";
import { ThumbsUp, HandsClapping, Heart, Confetti } from "phosphor-react-native";
import { CallReaction } from "@uniffy/proto/calls/v1/calls_pb";
import { useCall } from "@features/calls/CallContext";
import { useCallReactions } from "@features/calls/useCallsState";
import { AppText } from "@shared/components/AppText";
import { useTheme } from "@shared/hooks/useTheme";
import { SPACE } from "@theme/tokens";

const icons = {
  [CallReaction.AGREE]: ThumbsUp,
  [CallReaction.APPLAUSE]: HandsClapping,
  [CallReaction.LOVE]: Heart,
  [CallReaction.CELEBRATE]: Confetti,
};

// Positioned against the call stage it is rendered in, so it rides over the
// video and never over the controls or the chat input below it.
export function CallReactionOverlay() {
  const T = useTheme();
  const { session } = useCall();
  const received = useCallReactions();
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(timer);
  }, []);
  return (
    <View pointerEvents="none" style={styles.overlay}>
      {received
        .filter((r) => r.callId === session.callId && r.expiresAt > now)
        .slice(-3)
        .map((r) => {
          const Icon = icons[r.reaction as keyof typeof icons];
          if (!Icon) return null;
          return (
            <View key={r.id} style={[styles.pill, { backgroundColor: T.surfaceHigh }]}>
              <Icon size={20} color={T.accentText} weight="fill" />
              <AppText variant="subhead" weight="medium" numberOfLines={1} style={styles.name}>
                {r.displayName}
              </AppText>
            </View>
          );
        })}
    </View>
  );
}

const styles = StyleSheet.create({
  overlay: {
    position: "absolute",
    left: SPACE.xxl,
    right: SPACE.xxl,
    // Above the name of the tile below it.
    bottom: 44,
    gap: SPACE.sm,
    alignItems: "flex-start",
  },
  pill: {
    flexDirection: "row",
    alignItems: "center",
    gap: SPACE.sm,
    maxWidth: "100%",
    height: 36,
    paddingLeft: SPACE.md,
    paddingRight: SPACE.lg,
    borderRadius: 18,
  },
  name: { flexShrink: 1 },
});
