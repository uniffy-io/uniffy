import React from "react";
import { StyleSheet, View } from "react-native";
import { Check } from "phosphor-react-native";
import { useAuth } from "@core/providers/AuthContext";
import type { ChatLayout } from "@features/chat/chatPrefs";
import type { SerializedMessage } from "@features/chat/chatSerializer";
import { MessageRow } from "@features/chat/components/MessageRow";
import { AppText } from "@shared/components/AppText";
import { SurfaceLevelContext } from "@shared/components/surfaceLevel";
import { Touch } from "@shared/components/Touch";
import { useTheme } from "@shared/hooks/useTheme";
import { perPlatform } from "@theme/platform";
import { GUTTER, RADIUS, SPACE } from "@theme/tokens";

const LAYOUTS: { key: ChatLayout; label: string; hint: string }[] = [
  { key: "compact", label: "Compact", hint: "Everyone in one column" },
  { key: "bubbles", label: "Bubbles", hint: "Your messages on the right" },
];

const OTHER_NAME = "Elena Petrova";
const OTHER_ID = "other";
const OWN_ID = "own";
const NINE_THIRTY = Math.floor(new Date(2026, 0, 5, 9, 30).getTime() / 1000);

function sample(id: string, senderId: string, content: string, minute: number): SerializedMessage {
  const createdAtSeconds = NINE_THIRTY + minute * 60;
  return {
    id,
    channelId: "",
    senderId,
    senderType: "USER",
    content,
    rootId: null,
    replyToId: null,
    replyContext: null,
    threadReplyContext: null,
    editedAtSeconds: null,
    isDeleted: false,
    isPinned: false,
    metadata: {},
    createdAtSeconds,
    createdAtIso: new Date(createdAtSeconds * 1000).toISOString(),
    timeLabel: "",
    replyCount: 0,
    reactions: [],
    senderName: OTHER_NAME,
    senderAvatarUrl: null,
    attachments: [],
  };
}

const MESSAGES = [
  sample("1", OTHER_ID, "The plan for Friday is ready.", 0),
  sample("2", OWN_ID, "Great, I will read it now.", 2),
];

const ignore = () => {};
const noResult = () => undefined;

/** Both layouts of a conversation, drawn with the rows the chat uses. */
export function ChatLayoutPicker({
  value,
  onChange,
}: {
  value: ChatLayout;
  onChange: (layout: ChatLayout) => void;
}) {
  const T = useTheme();
  const { user } = useAuth();
  const ownName = user?.fullName || user?.username || "You";

  return (
    <View style={styles.cards} accessibilityRole="radiogroup" accessibilityLabel="Chat layout">
      {LAYOUTS.map(({ key, label, hint }) => {
        const selected = key === value;
        return (
          <Touch
            key={key}
            onPress={() => onChange(key)}
            accessibilityRole="radio"
            accessibilityLabel={`${label}, ${hint}`}
            accessibilityState={{ checked: selected }}
            style={[
              styles.card,
              { backgroundColor: T.pageBg, borderColor: selected ? T.accentText : T.border },
            ]}
          >
            <SurfaceLevelContext.Provider value="page">
              <View
                pointerEvents="none"
                style={styles.messages}
                accessibilityElementsHidden
                importantForAccessibility="no-hide-descendants"
              >
                {MESSAGES.map((message) => {
                  const isOwn = message.senderId === OWN_ID;
                  return (
                    <MessageRow
                      key={message.id}
                      message={
                        isOwn
                          ? {
                              ...message,
                              senderName: ownName,
                              senderAvatarUrl: user?.avatarUrl ?? null,
                            }
                          : message
                      }
                      organizationId=""
                      layout={key}
                      isOwn={isOwn}
                      startsGroup
                      endsGroup
                      namesSenders
                      agentActive={false}
                      toolResultFor={noResult}
                      onLongPress={ignore}
                      onPressFailed={ignore}
                      onToggleReaction={ignore}
                      onShowReactors={ignore}
                    />
                  );
                })}
              </View>
            </SurfaceLevelContext.Provider>
            <View style={[styles.caption, { borderTopColor: T.border }]}>
              <View style={styles.captionText}>
                <AppText>{label}</AppText>
                <AppText variant="subhead" tone="secondary">
                  {hint}
                </AppText>
              </View>
              {selected ? <Check size={22} color={T.accentText} weight="bold" /> : null}
            </View>
          </Touch>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  cards: { gap: SPACE.md, marginHorizontal: GUTTER },
  card: {
    borderRadius: perPlatform(RADIUS.card),
    borderCurve: "continuous",
    borderWidth: 1.5,
    overflow: "hidden",
  },
  messages: { paddingBottom: SPACE.lg },
  caption: {
    flexDirection: "row",
    alignItems: "center",
    gap: SPACE.md,
    paddingHorizontal: GUTTER,
    paddingVertical: SPACE.md,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  captionText: { flex: 1, minWidth: 0 },
});
