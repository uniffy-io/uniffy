import { useEffect, useRef, useState } from "react";
import { AccessibilityInfo, StyleSheet, View } from "react-native";
import {
  HandPalm,
  ThumbsUp,
  HandsClapping,
  Heart,
  Confetti,
  Smiley,
  ChatCircle,
  UsersThree,
} from "phosphor-react-native";
import { CallReaction } from "@uniffy/proto/calls/v1/calls_pb";
import { useCall } from "@features/calls/CallContext";
import { useActiveCall, useCallReactions } from "@features/calls/useCallsState";
import { useCallModeration } from "@features/calls/useCallModeration";
import { useCallParticipation } from "@features/calls/useCallParticipation";
import { ControlButton, tick } from "@features/calls/components/ControlButton";
import { CallSheetFeedback } from "@features/calls/components/CallSheetFeedback";
import { ScreenShareButton } from "@features/calls/components/ScreenShareButton";
import { AppText } from "@shared/components/AppText";
import { Avatar } from "@shared/components/Avatar";
import { BottomSheet } from "@shared/components/BottomSheet";
import { SheetHeader } from "@shared/components/SheetHeader";
import { SheetRow } from "@shared/components/SheetRow";
import { SheetScroll } from "@shared/components/SheetScroll";
import { Touch } from "@shared/components/Touch";
import { useTheme } from "@shared/hooks/useTheme";
import { GUTTER, RADIUS, SPACE } from "@theme/tokens";

/** Side by side at any text size, so the four words shrink rather than push each other out. */
const REACTION_FONT_SCALE = 1.2;

const reactions = [
  { value: CallReaction.AGREE, label: "Agree", Icon: ThumbsUp },
  { value: CallReaction.APPLAUSE, label: "Applause", Icon: HandsClapping },
  { value: CallReaction.LOVE, label: "Love", Icon: Heart },
  { value: CallReaction.CELEBRATE, label: "Celebrate", Icon: Confetti },
];

export function CallParticipation({
  chatOpen,
  onToggleChat,
}: {
  chatOpen: boolean;
  onToggleChat: () => void;
}) {
  const T = useTheme();
  const { session, room } = useCall();
  const call = useActiveCall(session.channelId ?? undefined);
  const received = useCallReactions();
  const canModerate = useCallModeration(session.callId, call?.hostUserId);
  const { pending, setHand, react } = useCallParticipation();
  const [palette, setPalette] = useState(false);
  const [queue, setQueue] = useState(false);

  const hands = (call?.participants ?? [])
    .filter((p) => p.handRaisedAt)
    .sort(
      (a, b) =>
        a.handRaisedAt!.localeCompare(b.handRaisedAt!) || a.identity.localeCompare(b.identity),
    );
  const handAnnouncement = hands.length
    ? `Hands raised in order: ${hands.map((p) => p.displayName).join(", ")}`
    : "No hands raised";
  // The queue as it stood on arrival is not news; only a change to it is.
  const lastAnnounced = useRef<string | null>(null);
  useEffect(() => {
    if (lastAnnounced.current !== null && lastAnnounced.current !== handAnnouncement)
      AccessibilityInfo.announceForAccessibility(handAnnouncement);
    lastAnnounced.current = handAnnouncement;
  }, [handAnnouncement]);
  const announced = useRef(new Set<string>());
  useEffect(() => {
    for (const r of received) {
      if (r.callId !== session.callId || r.expiresAt <= Date.now() || announced.current.has(r.id))
        continue;
      announced.current.add(r.id);
      AccessibilityInfo.announceForAccessibility(
        `${r.displayName}: ${reactions.find((o) => o.value === r.reaction)?.label ?? "Reaction"}`,
      );
    }
    const ids = new Set(received.map((r) => r.id));
    for (const id of announced.current) if (!ids.has(id)) announced.current.delete(id);
  }, [received, session.callId]);
  const identity = room?.localParticipant.identity;
  const raised = !!call?.participants.find((p) => p.identity === identity)?.handRaisedAt;
  // The bar dims only for a dropped connection: useCallParticipation already
  // drops a tap while a request is in flight, and dimming for that too would
  // flicker the whole row on every press.
  const offline = session.status !== "connected";
  const disabled = pending || offline;

  return (
    <View style={styles.row}>
      <ControlButton
        icon={HandPalm}
        tone={raised ? "active" : "default"}
        disabled={offline}
        onPress={() => void setHand(!raised)}
        label={raised ? "Lower hand" : "Raise hand"}
      />
      {hands.length > 0 ? (
        <ControlButton
          icon={UsersThree}
          tone="active"
          count={hands.length}
          onPress={() => setQueue(true)}
          label={`${hands.length} raised ${hands.length === 1 ? "hand" : "hands"}`}
          accessibilityHint="Shows the speaking queue"
        />
      ) : null}
      <ControlButton
        icon={Smiley}
        disabled={offline}
        onPress={() => setPalette(true)}
        label="Send a reaction"
      />
      <ScreenShareButton />
      <ControlButton
        icon={ChatCircle}
        tone={chatOpen ? "active" : "default"}
        onPress={onToggleChat}
        label={chatOpen ? "Close channel chat" : "Channel chat"}
      />

      <BottomSheet visible={palette} onClose={() => setPalette(false)}>
        <SheetHeader title="Reactions" />
        <View style={styles.reactions}>
          {reactions.map(({ value, label, Icon }) => (
            <Touch
              key={value}
              style={[styles.reaction, disabled && styles.reactionDisabled]}
              disabled={disabled}
              accessibilityRole="button"
              accessibilityState={{ disabled }}
              accessibilityLabel={label}
              onPress={() => {
                tick();
                void react(value);
                setPalette(false);
              }}
            >
              <Icon size={32} color={T.accentText} weight="duotone" />
              <AppText
                variant="footnote"
                tone="secondary"
                numberOfLines={1}
                maxFontSizeMultiplier={REACTION_FONT_SCALE}
              >
                {label}
              </AppText>
            </Touch>
          ))}
        </View>
      </BottomSheet>
      <BottomSheet visible={queue} onClose={() => setQueue(false)}>
        <SheetHeader title="Raised hands" />
        <CallSheetFeedback />
        <SheetScroll style={styles.list}>
          {hands.map((p, index) => {
            const canLower = canModerate || p.identity === identity;
            return (
              <SheetRow
                key={p.identity}
                leading={
                  <Avatar name={p.displayName} avatarUrl={p.avatarUrl ?? undefined} size={40} />
                }
                title={p.identity === identity ? `${p.displayName} (you)` : p.displayName}
                subtitle={index === 0 ? "Next to speak" : `Number ${index + 1} in the queue`}
                trailing={
                  canLower ? (
                    <AppText
                      variant="subhead"
                      weight="semibold"
                      tone={disabled ? "faint" : "accent"}
                    >
                      Lower
                    </AppText>
                  ) : undefined
                }
                accessibilityHint={canLower ? "Lowers this hand" : undefined}
                onPress={() => {
                  if (canLower && !disabled) void setHand(false, p.identity);
                }}
              />
            );
          })}
          {hands.length === 0 ? (
            <AppText variant="callout" tone="secondary" style={styles.empty}>
              No hand is raised.
            </AppText>
          ) : null}
        </SheetScroll>
      </BottomSheet>
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: "row", alignItems: "center", justifyContent: "space-evenly" },
  reactions: { flexDirection: "row", paddingHorizontal: SPACE.sm, paddingBottom: SPACE.sm },
  reaction: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    gap: SPACE.sm,
    paddingVertical: SPACE.md,
    borderRadius: RADIUS.menu,
  },
  reactionDisabled: { opacity: 0.4 },
  list: { maxHeight: 320 },
  empty: { paddingHorizontal: GUTTER, paddingBottom: SPACE.lg },
});
