import { useCallback, useMemo } from "react";
import { Alert } from "react-native";
import { useMountedRef } from "@shared/hooks/useMountedRef";
import { focusField } from "@shared/lib/focusField";
import {
  DEFAULT_BROADCAST_CONFIRM_THRESHOLD,
  broadcastMentionsIn,
  effectiveBroadcastKind,
} from "@shared/mentions/broadcastMentions";
import {
  comeBack,
  splice,
  wrapSelection as wrap,
  type ShownText,
} from "@shared/mentions/shownText";
import { useMentionInput } from "@shared/mentions/useMentionInput";
import { useUniffy } from "@core/providers/UniffyContext";
import { buildBroadcastSuggestions } from "@features/mentions/broadcastSuggestions";
import { useMentionSuggestions } from "@features/mentions/useMentionSuggestions";
import type { SerializedChannel, SerializedChatPolicy } from "@features/chat/chatSerializer";
import { useChatPermissions } from "@features/chat/useChatPermissions";

/** A text that waits while its composer is used for something else. */
export type StashedText = { shown: ShownText };

/**
 * Text of a composer with the mentions in it: the `@` suggestions, references from the picker and
 * the formatting buttons, which all write at the cursor. `onEdit` runs for each change of a person.
 */
export function useComposerDraft(
  channel: SerializedChannel | null | undefined,
  chatPolicy: SerializedChatPolicy | null | undefined,
  onEdit?: (shown: ShownText) => void,
) {
  const field = useMentionInput("", onEdit);
  const { shown, edit, take, getShown, inputRef } = field;
  const { canManageChat } = useChatPermissions();
  const { openReferencePicker } = useUniffy();

  // The server enforces the same gate on send; hiding the suggestions is UX.
  const canBroadcast = useMemo(() => {
    if (!channel || channel.channelType === "DIRECT" || channel.isAgentDm) return false;
    if (!chatPolicy || chatPolicy.minRole === "member") return true;
    if (canManageChat) return true;
    return channel.currentUserRole === "OWNER" || channel.currentUserRole === "ADMIN";
  }, [channel, chatPolicy, canManageChat]);
  const broadcastSuggestions = useMemo(
    () => (canBroadcast ? buildBroadcastSuggestions() : undefined),
    [canBroadcast],
  );
  const { pick: pickSuggestion, ...typeahead } = useMentionSuggestions(field, {
    order: "people",
    staticEntries: broadcastSuggestions,
  });

  const insertEmoji = useCallback(
    (emoji: string) => {
      edit((current, { start }) => {
        const caret = start + emoji.length;
        return {
          shown: splice(current, start, start, emoji),
          selection: { start: caret, end: caret },
        };
      });
    },
    [edit],
  );

  const wrapSelection = useCallback(
    (marker: string) => {
      focusField(
        inputRef,
        edit((current, range) => wrap(current, range, marker, marker)),
      );
    },
    [edit, inputRef],
  );

  const mounted = useMountedRef();
  /**
   * Empties the composer. The function it returns puts the message back, into `stash` while an edit
   * has the field, and is false once the field is gone.
   */
  const takeDraft = useCallback(() => {
    const taken = getShown();
    const giveBack = take();
    return (stash: StashedText | null = null) => {
      if (!mounted.current) return false;
      if (stash) stash.shown = comeBack(taken, stash.shown);
      else giveBack();
      return true;
    };
  }, [getShown, take, mounted]);

  return {
    ...field,
    /** What a person sees in the field. */
    draft: shown.text,
    typeahead,
    pickSuggestion,
    insertEmoji,
    wrapSelection,
    openReferencePicker,
    takeDraft,
  };
}

/** Asks before a message notifies a whole large channel. Runs `send` at once for any other. */
export function confirmBroadcast(
  content: string,
  memberCount: number,
  chatPolicy: SerializedChatPolicy | null | undefined,
  send: () => void,
): void {
  const broadcastKinds = broadcastMentionsIn(content);
  const threshold = chatPolicy?.confirmThreshold ?? DEFAULT_BROADCAST_CONFIRM_THRESHOLD;
  if (broadcastKinds.length === 0 || memberCount <= threshold) {
    send();
    return;
  }
  const kind = effectiveBroadcastKind(broadcastKinds);
  Alert.alert(
    "Notify the whole channel?",
    kind === "here"
      ? `This mentions @here. Members online right now, out of ${memberCount} in the channel, will be notified.`
      : `This mentions @channel. Up to ${memberCount} people will be notified.`,
    [
      { text: "Cancel", style: "cancel" },
      { text: "Send", onPress: send },
    ],
  );
}

const PLACEHOLDER_NAME_MAX = 24;

/** Cut by hand: iOS wraps a long placeholder and the field would grow with it. */
export function messagePlaceholder(name: string): string {
  const short =
    name.length > PLACEHOLDER_NAME_MAX
      ? `${name.slice(0, PLACEHOLDER_NAME_MAX - 1).trimEnd()}...`
      : name;
  return `Message ${short}`;
}
