import React, { useEffect } from "react";
import { StyleSheet, View } from "react-native";
import Animated, {
  Easing,
  cancelAnimation,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withDelay,
  withRepeat,
  withSequence,
  withTiming,
} from "react-native-reanimated";
import { AppText } from "@shared/components/AppText";
import { Button } from "@shared/components/Button";
import { useTheme } from "@shared/hooks/useTheme";
import { SPACE } from "@theme/tokens";

const BAR_COUNT = 4;
const BAR_STAGGER_MS = 130;
const WAVE_HALF_MS = 550;

function Bar({ index, color }: { index: number; color: string }) {
  const reducedMotion = useReducedMotion();
  const phase = useSharedValue(0.5);

  useEffect(() => {
    if (reducedMotion) return;
    // A shared value is a mutable UI-thread box; assigning `.value` is the only
    // way to drive it, and it is deliberately outside React's render state.
    // eslint-disable-next-line react/react-compiler
    phase.value = 0;
    phase.value = withDelay(
      index * BAR_STAGGER_MS,
      withRepeat(
        withSequence(
          withTiming(1, { duration: WAVE_HALF_MS, easing: Easing.inOut(Easing.ease) }),
          withTiming(0, { duration: WAVE_HALF_MS, easing: Easing.inOut(Easing.ease) }),
        ),
        -1,
      ),
    );
    return () => cancelAnimation(phase);
  }, [index, phase, reducedMotion]);

  const animatedStyle = useAnimatedStyle(() => ({
    opacity: 0.55 + phase.value * 0.45,
    transform: [{ scaleY: 0.35 + phase.value * 0.65 }],
  }));

  return <Animated.View style={[styles.bar, { backgroundColor: color }, animatedStyle]} />;
}

/** Equalizer-style "thinking" wave, matching the web chat indicator. */
export function TypingWave({ color }: { color: string }) {
  return (
    <View style={styles.wave} accessibilityElementsHidden>
      {Array.from({ length: BAR_COUNT }, (_, i) => (
        <Bar key={i} index={i} color={color} />
      ))}
    </View>
  );
}

export type TypingHuman = { id: string; name: string };

type TypingIndicatorProps = {
  agentIds: string[];
  humans: TypingHuman[];
  onStopAgents: (agentIds: string[]) => void;
};

function typingText(names: string[]): string {
  if (names.length === 1) return `${names[0]} is typing`;
  if (names.length === 2) return `${names[0]} and ${names[1]} are typing`;
  return "Several people are typing";
}

/** Who is writing, on a line above the composer. An agent can be stopped there. */
export function TypingIndicator({ agentIds, humans, onStopAgents }: TypingIndicatorProps) {
  const T = useTheme();
  const agentRuns = agentIds.length > 0;

  if (!agentRuns && humans.length === 0) return null;

  return (
    <View
      // Messages pass under the line, so it has the color of the page.
      style={[styles.row, { backgroundColor: T.pageBg }]}
      accessibilityLiveRegion="polite"
    >
      <TypingWave color={T.textDim} />
      <AppText variant="footnote" tone="secondary" numberOfLines={1} style={styles.label}>
        {agentRuns
          ? agentIds.length === 1
            ? "The agent is working"
            : "The agents are working"
          : typingText(humans.map((h) => h.name))}
      </AppText>
      {agentRuns ? (
        <Button
          size="small"
          kind="secondary"
          label="Stop"
          accessibilityLabel="Stop the agent"
          onPress={() => onStopAgents(agentIds)}
        />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: SPACE.sm,
    alignSelf: "flex-start",
    maxWidth: "100%",
    marginHorizontal: SPACE.md,
    marginBottom: SPACE.xs,
    paddingHorizontal: SPACE.md,
    minHeight: 28,
    borderRadius: 14,
  },
  wave: { flexDirection: "row", alignItems: "center", gap: 3, height: 12 },
  bar: { width: 3, height: 12, borderRadius: 2 },
  label: { flexShrink: 1 },
});
