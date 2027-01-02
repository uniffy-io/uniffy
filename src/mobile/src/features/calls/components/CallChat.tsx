import { useAuth } from "@core/providers/AuthContext";
import { MessageAttachments } from "@features/chat/components/MessageAttachments";
import { useEffect, useRef, useState } from "react";
import {
  AccessibilityInfo,
  ActivityIndicator,
  FlatList,
  Platform,
  StyleSheet,
  TextInput,
  View,
} from "react-native";
import { PaperPlaneRight, X } from "phosphor-react-native";
import { isUnsent } from "@features/chat/sendState";
import { useMessages } from "@features/chat/useChat";
import {
  useSendMessage,
  useDiscardFailedMessage,
  useRetryFailedMessage,
} from "@features/chat/useChatMutations";
import { useCall } from "@features/calls/CallContext";
import { callErrorMessage } from "@features/calls/callErrors";
import { MarkdownRenderer } from "@shared/components/MarkdownRenderer";
import { OfflineLine } from "@shared/components/OfflineState";
import { useMountedRef } from "@shared/hooks/useMountedRef";
import { useOffline } from "@shared/hooks/useOffline";
import { useTheme } from "@shared/hooks/useTheme";
import { AppText } from "@shared/components/AppText";
import { Button } from "@shared/components/Button";
import { IconButton } from "@shared/components/IconButton";
import { RetryLine } from "@shared/components/RetryLine";
import { SurfaceLevelContext } from "@shared/components/surfaceLevel";
import { beforeTyped } from "@shared/lib/beforeTyped";
import { perPlatform } from "@theme/platform";
import { GUTTER, RADIUS, SPACE } from "@theme/tokens";
import { TYPE } from "@theme/typography";
import { formatClock } from "@features/chat/chatSerializer";

export function CallChat({ channelId, onClose }: { channelId: string; onClose: () => void }) {
  const T = useTheme();
  const { organizationId } = useAuth();
  const { data, isLoading, isError, refetch, loadOlder, isLoadingOlder } = useMessages(channelId);
  const sendMessage = useSendMessage(channelId);
  const retryFailed = useRetryFailedMessage();
  const discard = useDiscardFailedMessage(channelId);
  const { showFeedback } = useCall();
  const offline = useOffline();
  const mounted = useMountedRef();
  const [draft, setDraft] = useState("");
  const previous = useRef<string | null>(null);
  const newest = data.find((message) => !isUnsent(message));
  useEffect(() => {
    if (newest && previous.current && previous.current !== newest.id)
      AccessibilityInfo.announceForAccessibility(`${newest.senderName}: ${newest.content}`);
    if (newest) previous.current = newest.id;
  }, [newest]);
  const send = async (content: string, failedId?: string) => {
    if (!content.trim()) return;
    try {
      if (failedId) await retryFailed.mutateAsync(failedId);
      else {
        setDraft("");
        await sendMessage.mutateAsync({
          content,
          composer: {
            onStored: () => {},
            giveBack: () => {
              if (!mounted.current) return false;
              setDraft((typed) => beforeTyped(content, typed));
              return true;
            },
          },
        });
      }
    } catch (error) {
      showFeedback(callErrorMessage(error));
    }
  };
  return (
    <SurfaceLevelContext.Provider value="card">
      <View style={[styles.panel, { backgroundColor: T.surface }]}>
        <View style={styles.header}>
          <View style={styles.headerText}>
            <AppText variant="headline">Channel chat</AppText>
            <AppText variant="footnote" tone="secondary">
              Messages stay in the channel after the call.
            </AppText>
          </View>
          <IconButton icon={X} label="Close chat" onPress={onClose} style={styles.close} />
        </View>
        {isLoading && offline ? (
          <OfflineLine />
        ) : isLoading ? (
          <ActivityIndicator size="small" color={T.textDim} style={styles.state} />
        ) : isError ? (
          <RetryLine text="Messages could not be loaded" onRetry={refetch} />
        ) : null}
        <FlatList
          inverted
          data={data}
          keyExtractor={(m) => m.id}
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={styles.messages}
          onEndReached={() => {
            if (!isLoadingOlder)
              void loadOlder().catch((error) => showFeedback(callErrorMessage(error)));
          }}
          renderItem={({ item }) => (
            <View style={styles.message}>
              <View style={styles.senderLine}>
                <AppText
                  variant="subhead"
                  weight="semibold"
                  numberOfLines={1}
                  style={styles.sender}
                >
                  {item.senderName}
                </AppText>
                <AppText variant="footnote" tone="secondary">
                  {formatClock(item.createdAtSeconds)}
                </AppText>
              </View>
              {item.isDeleted ? (
                <AppText variant="callout" tone="secondary">
                  Message deleted
                </AppText>
              ) : (
                <MarkdownRenderer density="message" place="chat" content={item.content} />
              )}
              {!item.isDeleted && organizationId ? (
                <MessageAttachments
                  attachments={item.attachments}
                  organizationId={organizationId}
                />
              ) : null}
              {item.metadata.failed === "1" ? (
                <View style={styles.failed}>
                  <AppText variant="footnote" tone="danger">
                    Not sent
                  </AppText>
                  <Button
                    kind="plain"
                    size="small"
                    label="Try again"
                    accessibilityLabel="Send again"
                    onPress={() => void send(item.content, item.id)}
                  />
                  <Button
                    kind="plain"
                    size="small"
                    label="Discard"
                    onPress={() => discard(item.id)}
                  />
                </View>
              ) : null}
            </View>
          )}
        />
        <View style={[styles.composer, { backgroundColor: T.surfaceHover }]}>
          <TextInput
            multiline
            {...(Platform.OS === "web" ? { rows: 1 } : null)}
            accessibilityLabel="Message channel"
            placeholder="Message channel"
            placeholderTextColor={T.textFaint}
            value={draft}
            onChangeText={setDraft}
            style={[styles.input, { color: T.text }]}
          />
          {draft.trim() ? (
            <IconButton
              icon={PaperPlaneRight}
              kind="accent"
              size={36}
              label="Send message"
              onPress={() => void send(draft)}
              style={styles.send}
            />
          ) : null}
        </View>
      </View>
    </SurfaceLevelContext.Provider>
  );
}

const styles = StyleSheet.create({
  panel: {
    flex: 1,
    borderRadius: perPlatform(RADIUS.card),
    borderCurve: "continuous",
    overflow: "hidden",
  },
  header: { flexDirection: "row", alignItems: "center", paddingLeft: GUTTER },
  headerText: { flex: 1, paddingTop: SPACE.md, paddingBottom: SPACE.sm },
  close: { marginRight: SPACE.xs },
  state: { alignItems: "center", gap: SPACE.sm, paddingVertical: SPACE.lg },
  messages: { paddingHorizontal: GUTTER, paddingVertical: SPACE.sm },
  message: { paddingVertical: SPACE.sm },
  senderLine: { flexDirection: "row", alignItems: "baseline", gap: 6 },
  sender: { flexShrink: 1 },
  failed: { flexDirection: "row", alignItems: "center", gap: SPACE.sm },
  composer: {
    flexDirection: "row",
    alignItems: "flex-end",
    margin: SPACE.sm,
    borderRadius: 24,
    borderCurve: "continuous",
  },
  input: {
    flex: 1,
    minHeight: 48,
    maxHeight: 110,
    paddingHorizontal: SPACE.lg,
    paddingVertical: 12,
    fontSize: TYPE.body.fontSize,
  },
  // Centred on one line of text, then pinned to its bottom as it grows.
  send: { margin: 6 },
});
