import React from "react";

import { PushPin, PushPinSlash } from "phosphor-react-native";
import { Avatar } from "@shared/components/Avatar";
import { BottomSheet } from "@shared/components/BottomSheet";
import { EmptyState } from "@shared/components/EmptyState";
import { ErrorState } from "@shared/components/ErrorState";
import { IconButton } from "@shared/components/IconButton";
import { ListRow } from "@shared/components/ListRow";
import { LoadingState } from "@shared/components/LoadingState";
import { SheetHeader } from "@shared/components/SheetHeader";
import { SheetScroll } from "@shared/components/SheetScroll";
import { formatMessageTime, type SerializedMessage } from "@features/chat/chatSerializer";
import { messagePreview } from "@features/chat/messagePreview";
import { usePinnedMessages } from "@features/chat/useChat";
import { useLiveNames } from "@shared/mentions/mentionStore";

/** Pinned messages of a channel. A press goes to the message when it is loaded. */
export function PinnedMessagesSheet({
  channelId,
  visible,
  onClose,
  onOpen,
  onUnpin,
}: {
  channelId: string;
  visible: boolean;
  onClose: () => void;
  onOpen: (message: SerializedMessage) => void;
  onUnpin: (messageId: string) => void;
}) {
  const query = usePinnedMessages(channelId, visible);
  const pinned = query.data ?? [];
  const liveNames = useLiveNames(pinned.map((message) => message.content));
  return (
    <BottomSheet visible={visible} onClose={onClose}>
      <SheetHeader title="Pinned messages" />
      {query.isPending ? (
        <LoadingState rows={3} leading="person" />
      ) : query.isError ? (
        <ErrorState onRetry={() => void query.refetch()} retrying={query.isFetching} />
      ) : pinned.length === 0 ? (
        <EmptyState
          icon={PushPin}
          title="No pinned messages yet"
          text="Hold a message and choose Pin."
        />
      ) : (
        <SheetScroll>
          {pinned.map((message) => {
            const unpin = {
              label: `Unpin message of ${message.senderName}`,
              onPress: () => onUnpin(message.id),
            };
            return (
              <ListRow
                key={message.id}
                leading={
                  <Avatar
                    name={message.senderName}
                    avatarUrl={message.senderAvatarUrl ?? undefined}
                    isAgent={message.senderType === "AGENT"}
                    size={40}
                  />
                }
                title={message.senderName}
                meta={formatMessageTime(message.createdAtSeconds)}
                subtitle={messagePreview(liveNames(message.content)) || "Attachment"}
                subtitleLines={2}
                separator={false}
                onPress={() => onOpen(message)}
                trailing={
                  <IconButton
                    icon={PushPinSlash}
                    iconSize={20}
                    tone="secondary"
                    {...unpin}
                    style={{ marginRight: -12 }}
                  />
                }
                spokenActions={[unpin]}
              />
            );
          })}
        </SheetScroll>
      )}
    </BottomSheet>
  );
}
