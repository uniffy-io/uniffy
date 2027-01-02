import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useAuth } from "@core/providers/AuthContext";
import { alertFailure } from "@shared/lib/alertFailure";
import { commentsApi } from "@shared/comments/commentsApi";
import type { CommentAnchor } from "@shared/comments/commentPlaces";
import { commentToPlain, type SerializedComment } from "@shared/comments/commentSerializer";
import { ContentType } from "@uniffy/proto/common/v1/common_pb";
import { CommentAnchorType } from "@uniffy/proto/comments/v1/comments_pb";

export interface CommentThread {
  comments: SerializedComment[];
  totalCount: number;
  openCount: number;
  resolvedCount: number;
}

function key(orgId: string | null, contentType: ContentType, contentId: string) {
  return ["comments", orgId, contentType, contentId];
}

export function useComments(contentType: ContentType, contentId: string | undefined) {
  const { organizationId, isAuthenticated } = useAuth();

  return useQuery({
    queryKey: key(organizationId, contentType, contentId ?? ""),
    enabled: !!organizationId && !!contentId && isAuthenticated,
    // The server tells of a new comment only those who take part in the thread.
    refetchOnMount: "always",
    queryFn: async (): Promise<CommentThread> => {
      const res = await commentsApi.listComments({
        organizationId: organizationId!,
        contentType,
        contentId: contentId!,
        page: 1,
        pageSize: 100,
      });
      return {
        comments: res.comments.map(commentToPlain),
        totalCount: res.totalCount,
        openCount: res.openCount,
        resolvedCount: res.resolvedCount,
      };
    },
  });
}

export function useCommentMutations(contentType: ContentType, contentId: string) {
  const { organizationId } = useAuth();
  const queryClient = useQueryClient();

  const invalidate = () => {
    queryClient.invalidateQueries({ queryKey: key(organizationId, contentType, contentId) });
  };

  const create = useMutation({
    mutationFn: (args: { body: string; parentCommentId?: string; anchor?: CommentAnchor }) =>
      commentsApi.createComment({
        organizationId: organizationId!,
        contentType,
        contentId,
        body: args.body,
        parentCommentId: args.parentCommentId,
        anchorType: args.anchor ? CommentAnchorType.SELECTION : CommentAnchorType.PAGE,
        anchorData: args.anchor,
      }),
    onSuccess: invalidate,
  });

  const update = useMutation({
    mutationFn: (args: { commentId: string; body: string }) =>
      commentsApi.updateComment({
        organizationId: organizationId!,
        commentId: args.commentId,
        body: args.body,
      }),
    onSuccess: invalidate,
  });

  const remove = useMutation({
    mutationFn: (commentId: string) =>
      commentsApi.deleteComment({ organizationId: organizationId!, commentId }),
    onSuccess: invalidate,
    onError: alertFailure("Could not delete", "The comment was not deleted."),
  });

  const setResolved = useMutation({
    mutationFn: async (args: { commentId: string; resolved: boolean }) => {
      if (args.resolved) {
        await commentsApi.resolveComment({
          organizationId: organizationId!,
          commentId: args.commentId,
        });
      } else {
        await commentsApi.reopenComment({
          organizationId: organizationId!,
          commentId: args.commentId,
        });
      }
    },
    onSuccess: invalidate,
    onError: (error, { resolved }) =>
      resolved
        ? alertFailure("Could not resolve", "The comment is still open.")(error)
        : alertFailure("Could not reopen", "The comment is still resolved.")(error),
  });

  const toggleReaction = useMutation({
    networkMode: "online",
    mutationFn: async (args: { commentId: string; emoji: string; add: boolean }) => {
      if (args.add) {
        await commentsApi.addReaction({
          organizationId: organizationId!,
          commentId: args.commentId,
          emoji: args.emoji,
        });
      } else {
        await commentsApi.removeReaction({
          organizationId: organizationId!,
          commentId: args.commentId,
          emoji: args.emoji,
        });
      }
    },
    onSuccess: invalidate,
    onError: alertFailure("Could not react", "The reaction was not saved."),
  });

  return { create, update, remove, setResolved, toggleReaction };
}
