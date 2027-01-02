import type { Icon as PhosphorIcon } from "phosphor-react-native";
import type { SerializedSearchResult } from "@features/search/searchSerializer";
import { CONTENT_ICONS, iconForUrn } from "@shared/lib/contentIcons";
import { contentTypeLabel } from "@shared/lib/contentTypes";

type Kind = Pick<SerializedSearchResult, "urn" | "type" | "isNoteFolder">;

export function resultIcon({ urn, isNoteFolder }: Kind): PhosphorIcon {
  return isNoteFolder ? CONTENT_ICONS.FOLDER : iconForUrn(urn);
}

export function resultLabel({ type, isNoteFolder }: Kind): string {
  return isNoteFolder ? "Folder" : contentTypeLabel(type);
}
