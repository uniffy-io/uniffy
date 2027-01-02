import { formatRelativeSeconds } from "@shared/lib/dateFormatting";
import { timestampSeconds } from "@shared/lib/timestamps";
import type { CommentAnchor } from "@shared/comments/commentPlaces";
import {
  CommentAnchorType,
  type Comment as ProtoComment,
} from "@uniffy/proto/comments/v1/comments_pb";

export interface SerializedReaction {
  emoji: string;
  count: number;
  currentUserReacted: boolean;
}

/** What a comment is about, when that is not the page as a whole. */
export type CommentPlace =
  | { kind: "words"; anchor: CommentAnchor }
  /** Only the web app can show where on the page that is. */
  | { kind: "media" | "block" };

export interface SerializedComment {
  id: string;
  authorId: string;
  authorName: string;
  authorAvatarUrl: string | null;
  body: string;
  place: CommentPlace | null;
  isResolved: boolean;
  resolvedByName: string | null;
  createdAtSeconds: number;
  timeLabel: string;
  isEdited: boolean;
  replyCount: number;
  reactions: SerializedReaction[];
  replies: SerializedComment[];
}

function placeOf({ anchorType, anchorData }: ProtoComment): CommentPlace | null {
  if (anchorType === CommentAnchorType.MEDIA) return { kind: "media" };
  if (anchorType === CommentAnchorType.BLOCK) return { kind: "block" };
  const { from, to, text } = anchorData ?? {};
  if (anchorType !== CommentAnchorType.SELECTION || typeof text !== "string" || !text.trim()) {
    return null;
  }
  const numberOf = (value: unknown) => (typeof value === "number" ? value : 0);
  return { kind: "words", anchor: { from: numberOf(from), to: numberOf(to), text } };
}

export function commentToPlain(proto: ProtoComment): SerializedComment {
  const createdAtSeconds = timestampSeconds(proto.createdAt);
  return {
    id: proto.id,
    authorId: proto.authorId,
    authorName: proto.authorName || "Unknown",
    authorAvatarUrl: proto.authorAvatarUrl || null,
    // Canonical body with [[[label|urn]]] mentions preserved so the sheet can
    // render them as navigable chips.
    body: proto.body,
    place: placeOf(proto),
    isResolved: proto.isResolved,
    resolvedByName: proto.resolvedByName || null,
    createdAtSeconds,
    timeLabel: formatRelativeSeconds(createdAtSeconds),
    isEdited: !!proto.updatedAt && timestampSeconds(proto.updatedAt) > createdAtSeconds + 1,
    replyCount: proto.replyCount,
    reactions: proto.reactions.map((r) => ({
      emoji: r.emoji,
      count: r.count,
      currentUserReacted: r.currentUserReacted,
    })),
    replies: proto.replies.map(commentToPlain),
  };
}
