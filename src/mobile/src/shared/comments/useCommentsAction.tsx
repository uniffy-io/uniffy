import React, { useCallback, useState } from "react";
import { HEADER_ICONS } from "@shared/components/headerIcons";
import type { HeaderAction, HeaderMenuItem } from "@shared/components/screenHeaderTypes";
import { CommentsSheet } from "@shared/comments/CommentsSheet";
import type { CommentsPage, CommentsTarget } from "@shared/comments/CommentsSheet";
import { useComments } from "@shared/comments/useComments";
import { useReadOnReturn } from "@shared/hooks/useReadOnReturn";
import type { ContentType } from "@uniffy/proto/common/v1/common_pb";

type CommentsAction = {
  /** For the visible actions of a header. The number of open comments is its badge. */
  action: HeaderAction;
  /** For its menu, where the count is part of the label. */
  menuItem: HeaderMenuItem;
  /** Opens the comments at one of them, or with the words a new one is about. */
  openAt: (target: CommentsTarget) => void;
  /** Render it once, anywhere in the screen. */
  sheet: React.ReactNode;
};

/** Opens the comments of any content from a header. `page` is for a text that shows their places. */
export function useCommentsAction(
  contentType: ContentType,
  contentId: string | undefined,
  page?: CommentsPage,
): CommentsAction {
  const [open, setOpen] = useState(false);
  const [target, setTarget] = useState<CommentsTarget | null>(null);
  const openAt = useCallback((next: CommentsTarget | null) => {
    setTarget(next);
    setOpen(true);
  }, []);
  const thread = useComments(contentType, contentId);
  useReadOnReturn(thread);
  const count = thread.data?.openCount ?? 0;
  const shared = {
    key: "comments",
    icon: HEADER_ICONS.comments,
    disabled: !contentId,
    onPress: () => openAt(null),
  };
  return {
    action: { ...shared, label: "Comments", badge: count, badgeTone: "neutral" },
    menuItem: { ...shared, label: count > 0 ? `Comments (${count})` : "Comments" },
    openAt,
    sheet: contentId ? (
      <CommentsSheet
        visible={open}
        onClose={() => setOpen(false)}
        contentType={contentType}
        contentId={contentId}
        target={target}
        page={page}
      />
    ) : null,
  };
}
