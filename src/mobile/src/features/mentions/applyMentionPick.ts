import { insertMention, type ShownEdit, type ShownText } from "@shared/mentions/shownText";
import type { MentionToken } from "@features/mentions/useMentionTypeahead";
import type { SerializedSearchResult } from "@features/search/searchSerializer";

/** Puts the picked item in place of the `@` word that searched for it. */
export function applyMentionPick(
  shown: ShownText,
  token: MentionToken,
  item: SerializedSearchResult,
): ShownEdit {
  // Broadcast suggestions are called "@channel", and the field adds its own "@".
  return insertMention(shown, token, { label: item.title.replace(/^@+/, ""), urn: item.urn });
}
