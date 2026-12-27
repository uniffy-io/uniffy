import { useEffect, useCallback, useState } from "react";
import { X, CircleNotch } from "@phosphor-icons/react";
import { PortalMenu } from "@/components/ui/portal-menu";
import { CommentThread } from "@/features/comments/components/CommentThread";
import { serializeComment } from "@/features/comments/store/commentsSlice";
import type { SerializedComment } from "@/features/comments/store/commentsSlice";
import { commentsApi } from "@/features/comments/api/commentsApi";
import { useAppSelector } from "@/app/hooks";

/** `w-80`, centered under the commented text. */
const WIDTH = 320;
const GAP = 8;

interface CommentThreadPopoverProps {
  comment: SerializedComment;
  contentType: number;
  contentId: string;
  anchorRect: DOMRect;
  onClose: () => void;
  onRefresh: () => void;
}

export function CommentThreadPopover({
  comment,
  contentType,
  contentId,
  anchorRect,
  onClose,
  onRefresh,
}: CommentThreadPopoverProps) {
  const organizationId = useAppSelector((state) => state.auth.currentOrganizationId);
  const [fullComment, setFullComment] = useState<SerializedComment>(comment);
  const [loading, setLoading] = useState(true);

  const fetchFullComment = useCallback(async () => {
    if (!organizationId) return;
    try {
      const response = await commentsApi.getComment({
        organizationId,
        commentId: comment.id,
      });
      if (response.comment) {
        setFullComment(serializeComment(response.comment));
      }
    } catch {
      // Fall through with the list-side comment (no replies).
    } finally {
      setLoading(false);
    }
  }, [organizationId, comment.id]);

  useEffect(() => {
    // eslint-disable-next-line react/react-compiler -- pulling the comment with its replies is the whole point of this effect; the setStates it reaches are the async results, not derived render state
    fetchFullComment();
  }, [fetchFullComment]);

  const handleRefresh = useCallback(() => {
    onRefresh();
    fetchFullComment();
  }, [onRefresh, fetchFullComment]);

  return (
    <PortalMenu
      open
      onClose={onClose}
      position={{
        x: anchorRect.left + anchorRect.width / 2 - WIDTH / 2,
        y: anchorRect.bottom + GAP,
        height: anchorRect.height + 2 * GAP,
      }}
      className="max-h-96 w-80 py-0"
    >
      <div className="flex items-center justify-between px-3 py-2 border-b border-border">
        <span className="text-xs font-medium text-muted-foreground">Comment thread</span>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close"
          className="p-0.5 text-muted-foreground hover:text-foreground rounded transition-colors"
        >
          <X size={14} />
        </button>
      </div>

      {loading ? (
        <div className="flex items-center justify-center py-6">
          <CircleNotch size={20} className="animate-spin text-muted-foreground" />
        </div>
      ) : (
        <CommentThread
          comment={fullComment}
          contentType={contentType}
          contentId={contentId}
          onRefresh={handleRefresh}
        />
      )}
    </PortalMenu>
  );
}
