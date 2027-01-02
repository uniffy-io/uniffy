import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { anchorOnPage, createMarkFinder, type CommentAnchor } from "@shared/comments/commentPlaces";
import { useComments } from "@shared/comments/useComments";
import { useCommentsAction } from "@shared/comments/useCommentsAction";
import { parseMarkdown } from "@shared/markdown/parseMarkdown";
import {
  lettersOfBlocks,
  markBlocks,
  placesOfWords,
  shownMarks,
  type WordMark,
} from "@shared/markdown/wordMarks";
import { createShownWords, type HeldWords, type WordTools } from "@shared/markdown/wordTools";
import { holdHaptic } from "@shared/navigation/hubHaptics";
import { createLetterReader } from "@shared/realtime/markdownLetters";
import type { ContentType } from "@uniffy/proto/common/v1/common_pb";

type Commented = { id: string; anchor: CommentAnchor };

const NO_COMMENTS: readonly Commented[] = [];
const NO_MARKS: readonly WordMark[] = [];

/**
 * Comments of a page that shows a Markdown text. Their words have a mark in it, and who may comment
 * begins a comment on a paragraph with a long press.
 */
export function useTextComments({
  contentType,
  contentId,
  source,
  page,
  canComment,
  isDrawn,
}: {
  contentType: ContentType;
  contentId: string | undefined;
  source: string;
  /** The part of the source that the page shows, which is its end or all of it. */
  page: string;
  canComment: boolean;
  /** Marks need the whole text, so they wait until the page has drawn it. */
  isDrawn: boolean;
}) {
  const thread = useComments(contentType, contentId).data;
  const commented = useMemo(() => {
    const open = (thread?.comments ?? []).flatMap(({ id, isResolved, place }): Commented[] =>
      !isResolved && place?.kind === "words" ? [{ id, anchor: place.anchor }] : [],
    );
    return open.length > 0 ? open : NO_COMMENTS;
  }, [thread]);

  const [lettersOf] = useState(createLetterReader);
  const [findMarks] = useState(createMarkFinder);
  const { marks, placed } = useMemo(() => {
    if (!isDrawn || commented.length === 0) return { marks: NO_MARKS, placed: new Set<string>() };
    const blocks = parseMarkdown(page, "space");
    const found = findMarks(lettersOf(source), lettersOfBlocks(blocks), commented);
    return { marks: found, placed: shownMarks(markBlocks(blocks, found)) };
  }, [lettersOf, findMarks, source, page, commented, isDrawn]);

  const [shown] = useState(createShownWords);
  const { action, sheet, openAt } = useCommentsAction(contentType, contentId, {
    placed,
    onShow: shown.show,
  });

  const newest = useRef({ source, page });
  useLayoutEffect(() => {
    newest.current = { source, page };
  });
  const tools = useMemo((): WordTools => {
    const open = ({ letters, place }: HeldWords) => {
      const now = newest.current;
      const blocks = parseMarkdown(now.page, "space");
      const start = placesOfWords(blocks, letters)[place];
      if (start === undefined) return;
      const range = { start, end: start + letters.length };
      const anchor = anchorOnPage(lettersOf(now.source), lettersOfBlocks(blocks), range);
      if (!anchor) return;
      holdHaptic();
      openAt({ anchor });
    };
    return {
      shown,
      onPressMark: (commentId) => openAt({ commentId }),
      ...(canComment ? { hold: { label: "Comment", open } } : null),
    };
  }, [shown, openAt, canComment, lettersOf]);

  const text = useMemo(() => ({ marks, tools }), [marks, tools]);
  return { action, sheet, text };
}
