import React, { useMemo, useState } from "react";
import { Alert } from "react-native";
import { ChatsCircle, Hash, Lock, Plus } from "phosphor-react-native";
import { useChannels } from "@features/chat/useChat";
import { useCreateChannel } from "@features/chat/useChatMutations";
import { BottomSheet } from "@shared/components/BottomSheet";
import { ListRow } from "@shared/components/ListRow";
import { LoadingState } from "@shared/components/LoadingState";
import { NoMatches } from "@shared/components/NoMatches";
import { RetryLine } from "@shared/components/RetryLine";
import { SheetHeader } from "@shared/components/SheetHeader";
import { SheetRow } from "@shared/components/SheetRow";
import { SheetScroll } from "@shared/components/SheetScroll";
import { SheetSearchBar } from "@shared/components/SheetSearchBar";
import { userFacingError } from "@shared/lib/userFacingError";

interface MeetingChannelPickerProps {
  selectedChannelId: string | null;
  onSelect: (channelId: string | null) => void;
  /** Reports a channel made here, so the event can mark it as its own. */
  onCreateRoom: (channelId: string) => void;
  /** Names a channel made here. */
  eventTitle: string;
}

/** The row for the channel a call of an event runs in, with its sheet. */
export function MeetingChannelPicker({
  selectedChannelId,
  onSelect,
  onCreateRoom,
  eventTitle,
}: MeetingChannelPickerProps) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const { channels, isLoading, isError, refetch } = useChannels();
  const failed = isError && channels.length === 0;
  const createChannel = useCreateChannel();

  const selected = channels.find((channel) => channel.id === selectedChannelId);
  const shown = useMemo(() => {
    const text = query.trim().toLowerCase();
    return channels.filter(
      (channel) =>
        // A call needs a room other people can join.
        !channel.isAgentDm &&
        !channel.isSelfDm &&
        !channel.isArchived &&
        channel.displayName.toLowerCase().includes(text),
    );
  }, [channels, query]);

  const close = () => {
    setOpen(false);
    setQuery("");
  };
  const createRoom = () =>
    createChannel.mutate(
      { name: eventTitle.trim() || "Meeting", channelType: "PRIVATE" },
      {
        onSuccess: ({ channel }) => {
          if (!channel) return;
          onCreateRoom(channel.id);
          close();
        },
        onError: (error) =>
          Alert.alert(
            "Could not create the channel",
            userFacingError(error, "Pick another one, or try again."),
          ),
      },
    );

  return (
    <>
      <ListRow
        title="Channel"
        value={selected?.displayName ?? (selectedChannelId ? "Chosen" : "Choose")}
        chevron
        onPress={() => setOpen(true)}
      />
      <BottomSheet visible={open} onClose={close}>
        <SheetHeader
          title="Channel for the call"
          busy={createChannel.isPending}
          actions={
            selected
              ? [
                  {
                    label: "Remove",
                    tone: "muted",
                    onPress: () => {
                      onSelect(null);
                      close();
                    },
                  },
                ]
              : undefined
          }
        />
        <SheetSearchBar value={query} onChangeText={setQuery} placeholder="Search channels" />
        <SheetScroll>
          <SheetRow
            icon={Plus}
            title="New private channel"
            subtitle="Named after this event"
            disabled={createChannel.isPending}
            onPress={createRoom}
          />
          {shown.map((channel) => (
            <SheetRow
              key={channel.id}
              icon={
                channel.channelType === "PUBLIC"
                  ? Hash
                  : channel.channelType === "PRIVATE"
                    ? Lock
                    : ChatsCircle
              }
              title={channel.displayName}
              selected={channel.id === selectedChannelId}
              onPress={() => {
                onSelect(channel.id);
                close();
              }}
            />
          ))}
          {isLoading ? <LoadingState rows={4} leading="none" part /> : null}
          {failed ? (
            <RetryLine text="Channels could not be loaded" onRetry={refetch} />
          ) : !isLoading && shown.length === 0 ? (
            <NoMatches query={query.trim()} />
          ) : null}
        </SheetScroll>
      </BottomSheet>
    </>
  );
}
