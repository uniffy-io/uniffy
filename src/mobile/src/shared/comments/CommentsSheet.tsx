import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { FlatList, StyleSheet, View } from "react-native";
import type { TextInput } from "react-native";
import { ChatText, CheckCircle } from "phosphor-react-native";
import { ActionSheet } from "@shared/components/ActionSheet";
import type { ActionItem } from "@shared/components/ActionSheet";
import { Avatar } from "@shared/components/Avatar";
import { BottomSheet } from "@shared/components/BottomSheet";
import { EmptyState } from "@shared/components/EmptyState";
import { ErrorState } from "@shared/components/ErrorState";
import { LoadingState } from "@shared/components/LoadingState";
import { SheetHeader } from "@shared/components/SheetHeader";
import { MentionSheetScope } from "@shared/mentions/MentionSheet";
import { useAuth } from "@core/providers/AuthContext";
import { CommentComposer } from "@shared/comments/CommentComposer";
import type { CommentAnchor } from "@shared/comments/commentPlaces";
import { CommentRow } from "@shared/comments/CommentRow";
import { useComments, useCommentMutations } from "@shared/comments/useComments";
import type { CommentThread } from "@shared/comments/useComments";
import type { SerializedComment } from "@shared/comments/commentSerializer";
import { HEADER_ICONS } from "@shared/components/headerIcons";
import { useLiveText, useQuote } from "@shared/mentions/mentionStore";
import { mentionsAsWords } from "@shared/mentions/mentionText";
import { useShownField } from "@shared/mentions/useShownField";
import { sendOrRetry, tellIfOffline } from "@shared/lib/alertFailure";
import { confirmDestructive } from "@shared/lib/confirmDestructive";
import { focusField } from "@shared/lib/focusField";
import type { ContentType } from "@uniffy/proto/common/v1/common_pb";
import { SPACE } from "@theme/tokens";

type Draft =
  | { kind: "reply" | "edit"; comment: SerializedComment }
  | { kind: "words"; anchor: CommentAnchor; quote: string };

/** What the comments were opened for: one of them, or words that get a new one. */
export type CommentsTarget = { commentId: string } | { anchor: CommentAnchor; quote?: string };

/** A page behind the sheet that shows where its comments belong. */
export type CommentsPage = {
  /** The words of comments with the mentions in them, as far as they are still in the text. */
  quotes: ReadonlyMap<string, string>;
  /** The comments whose words have a mark there. */
  placed: ReadonlySet<string>;
  onShow: (commentId: string) => void;
};

// Rows below the one that is opened, so it can stand at the top.
const ROWS_BELOW = 10;
const MEASURE_MS = 50;

function labelOf(draft: Draft, quote: string): string {
  if (draft.kind === "words") return quote;
  return draft.kind === "edit" ? "Editing comment" : `Reply to ${draft.comment.authorName}`;
}

function countLine(thread: CommentThread | undefined): string | undefined {
  if (!thread || thread.totalCount === 0) return undefined;
  const total = `${thread.totalCount} ${thread.totalCount === 1 ? "comment" : "comments"}`;
  return thread.resolvedCount > 0 ? `${total}, ${thread.resolvedCount} resolved` : total;
}

export function CommentsSheet({
  visible,
  onClose,
  contentType,
  contentId,
  target = null,
  page,
}: {
  visible: boolean;
  onClose: () => void;
  contentType: ContentType;
  contentId: string;
  target?: CommentsTarget | null;
  page?: CommentsPage;
}) {
  const { user } = useAuth();
  const currentUserId = user?.id ?? "";
  const thread = useComments(contentType, contentId);
  const { create, update, remove, setResolved, toggleReaction } = useCommentMutations(
    contentType,
    contentId,
  );

  const input = useRef<TextInput>(null);
  const { shown, onChangeText, onSelectionChange, load, take, getSource } = useShownField();
  const [draft, setDraft] = useState<Draft | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  // Outlives the open state, so the menu keeps its content while it slides away.
  const [menuFor, setMenuFor] = useState<{ comment: SerializedComment; isReply: boolean } | null>(
    null,
  );

  const isEditing = useRef(false);
  useLayoutEffect(() => {
    isEditing.current = draft?.kind === "edit";
  });
  useEffect(() => {
    if (!target || !("anchor" in target)) return;
    if (isEditing.current) load("");
    // eslint-disable-next-line react/react-compiler
    setDraft({ kind: "words", anchor: target.anchor, quote: target.quote ?? target.anchor.text });
  }, [target, load]);

  const comments = thread.data?.comments;
  const list = useRef<FlatList<SerializedComment>>(null);
  const reached = useRef<CommentsTarget | null>(null);
  const targetId = target && "commentId" in target ? target.commentId : null;
  const targetIndex = comments?.findIndex(({ id }) => id === targetId) ?? -1;
  const scrollToTarget = () => {
    if (targetIndex <= 0 || reached.current === target) return;
    reached.current = target;
    list.current?.scrollToIndex({ index: targetIndex, animated: false });
  };

  const sending = create.isPending || update.isPending;
  const { refetch } = thread;
  useEffect(() => {
    if (visible) void refetch();
  }, [visible, refetch]);
  const close = () => {
    if (draft?.kind === "words" && !getSource().trim()) setDraft(null);
    onClose();
  };
  const send = () => {
    const body = getSource().trim();
    if (!body || sending) return;
    if (draft?.kind === "edit" && body === draft.comment.body.trim()) {
      load("");
      setDraft(null);
      return;
    }
    if (tellIfOffline(draft?.kind === "edit" ? "Could not save" : "Could not send")) return;
    const putBack = take();
    setDraft(null);
    // The field shows the comment again, over what was typed since.
    const giveBack = () => {
      putBack();
      setDraft((since) => since ?? draft);
    };
    if (draft?.kind === "edit") {
      const change = { commentId: draft.comment.id, body };
      sendOrRetry(
        () => update.mutateAsync(change),
        "Could not save",
        "The comment was not changed.",
        giveBack,
      );
    } else {
      const about =
        draft?.kind === "words" ? { anchor: draft.anchor } : { parentCommentId: draft?.comment.id };
      sendOrRetry(
        () => create.mutateAsync({ body, ...about }),
        "Could not send",
        "The comment was not posted.",
        giveBack,
      );
    }
  };

  const reply = useCallback((comment: SerializedComment) => {
    setDraft({ kind: "reply", comment });
    focusField(input);
  }, []);

  const edit = (comment: SerializedComment) => {
    setDraft({ kind: "edit", comment });
    load(comment.body);
    focusField(input);
  };

  const react = useCallback(
    (comment: SerializedComment, emoji: string) => {
      const existing = comment.reactions.find((reaction) => reaction.emoji === emoji);
      toggleReaction.mutate({ commentId: comment.id, emoji, add: !existing?.currentUserReacted });
    },
    [toggleReaction],
  );

  const openMenu = useCallback((comment: SerializedComment, isReply: boolean) => {
    setMenuFor({ comment, isReply });
    setMenuOpen(true);
  }, []);

  const placed = page?.placed;
  const onShow = page?.onShow;
  const quotes = page?.quotes;
  const renderItem = useCallback(
    ({ item }: { item: SerializedComment }) => (
      <CommentRow
        comment={item}
        currentUserId={currentUserId}
        onReply={reply}
        onReact={react}
        onMore={openMenu}
        onShow={(comment) => onShow?.(comment.id)}
        isPlaced={placed?.has(item.id)}
        quote={quotes?.get(item.id)}
        isTarget={item.id === targetId}
      />
    ),
    [currentUserId, reply, react, openMenu, placed, quotes, onShow, targetId],
  );

  const menuComment = menuFor?.comment;
  const menuText = useLiveText(menuComment?.body ?? "");
  const quote = useQuote(draft?.kind === "words" ? draft.quote : "");
  const answerActions: ActionItem[] =
    menuComment && !menuFor.isReply
      ? [
          {
            icon: HEADER_ICONS.reply,
            label: "Reply",
            onPress: () => reply(menuComment),
          },
          {
            icon: menuComment.isResolved ? HEADER_ICONS.restore : CheckCircle,
            label: menuComment.isResolved ? "Reopen" : "Resolve",
            onPress: () =>
              setResolved.mutate({ commentId: menuComment.id, resolved: !menuComment.isResolved }),
          },
        ]
      : [];
  const ownActions: ActionItem[] =
    menuComment && menuComment.authorId === currentUserId
      ? [
          { icon: HEADER_ICONS.edit, label: "Edit", onPress: () => edit(menuComment) },
          {
            icon: HEADER_ICONS.trash,
            label: "Delete",
            isDanger: true,
            onPress: () =>
              confirmDestructive({
                title: "Delete comment",
                message: "This cannot be undone.",
                confirmLabel: "Delete comment",
                onConfirm: () => remove.mutate(menuComment.id),
              }),
          },
        ]
      : [];

  return (
    <BottomSheet visible={visible} onClose={close} style={styles.sheet} padBottom={false}>
      <MentionSheetScope>
        <SheetHeader title="Comments" subtitle={countLine(thread.data)} />

        {!thread.data ? (
          <View style={styles.fill}>
            {thread.isPending ? (
              <LoadingState rows={5} leading="person" />
            ) : (
              <ErrorState onRetry={() => void thread.refetch()} retrying={thread.isFetching} />
            )}
          </View>
        ) : (
          <FlatList
            ref={list}
            data={comments}
            renderItem={renderItem}
            keyExtractor={(item) => item.id}
            initialNumToRender={Math.max(0, targetIndex) + ROWS_BELOW}
            onContentSizeChange={scrollToTarget}
            onScrollToIndexFailed={() => {
              reached.current = null;
              setTimeout(scrollToTarget, MEASURE_MS);
            }}
            // Without a flex of its own the list sizes to its content and
            // refuses to give ground, so when the keyboard shrinks the sheet it
            // is the composer - the last child - that gets pushed out of the
            // clipped box, exactly when it is the thing being typed into.
            style={styles.fill}
            contentContainerStyle={styles.content}
            keyboardShouldPersistTaps="handled"
            ListEmptyComponent={
              <EmptyState icon={ChatText} title="No comments yet" text="Write the first one." />
            }
          />
        )}

        <CommentComposer
          ref={input}
          value={shown.text}
          onChangeText={onChangeText}
          onSelectionChange={onSelectionChange}
          onSend={send}
          sending={sending}
          context={
            draft && {
              kind: draft.kind,
              label: labelOf(draft, quote),
            }
          }
          autoFocus={draft?.kind === "words"}
          onCancelContext={() => {
            if (draft?.kind === "edit") load("");
            setDraft(null);
          }}
        />

        <ActionSheet
          visible={menuOpen}
          onClose={() => setMenuOpen(false)}
          title={menuComment?.authorName ?? ""}
          subtitle={mentionsAsWords(menuText) || undefined}
          leading={
            menuComment ? (
              <Avatar
                name={menuComment.authorName}
                avatarUrl={menuComment.authorAvatarUrl ?? undefined}
                size={40}
              />
            ) : undefined
          }
          actions={[...answerActions, ...ownActions]}
        />
      </MentionSheetScope>
    </BottomSheet>
  );
}

const styles = StyleSheet.create({
  // A fixed tall sheet rather than the shell's content-sized default: the thread
  // scrolls, and a sheet that resized per comment count would be unusable.
  sheet: { height: "80%" },
  fill: { flex: 1 },
  content: { flexGrow: 1, paddingBottom: SPACE.sm },
});
