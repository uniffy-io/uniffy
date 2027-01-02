import { useState } from "react";
import { Alert } from "react-native";
import { anchorInSource } from "@shared/comments/commentPlaces";
import { useCommentsAction } from "@shared/comments/useCommentsAction";
import { parseMarkdown } from "@shared/markdown/parseMarkdown";
import { quoteOfBlocks } from "@shared/markdown/wordMarks";
import type { TextSelection } from "@shared/mentions/shownText";
import { createLetterReader } from "@shared/realtime/markdownLetters";
import type { ContentType } from "@uniffy/proto/common/v1/common_pb";

/** Comments on words that are selected in an editor. An item that is not created yet has none. */
export function useCommentOnSelection(contentType: ContentType, contentId: string | undefined) {
  const { openAt, sheet } = useCommentsAction(contentType, contentId);
  const [lettersOf] = useState(createLetterReader);
  const commentOn = (source: string, words: TextSelection) => {
    const anchor = anchorInSource(lettersOf(source), source, words);
    if (!anchor) {
      Alert.alert("Nothing to comment on", "Select some words first.");
      return;
    }
    const selected = parseMarkdown(source.slice(words.start, words.end), "space");
    openAt({ anchor, quote: quoteOfBlocks(selected) });
  };
  return { onComment: contentId ? commentOn : undefined, sheet };
}
