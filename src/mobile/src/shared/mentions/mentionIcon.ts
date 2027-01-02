import { Lock, Trash } from "phosphor-react-native";
import type { Icon as PhosphorIcon } from "phosphor-react-native";
import { CONTENT_ICONS, iconForUrn } from "@shared/lib/contentIcons";
import type { MentionState } from "@shared/mentions/mentionState";

/** The icon of a reference in a row or a sheet, which also tells that it is closed or gone. */
export function mentionIcon(urn: string, state: MentionState | undefined): PhosphorIcon {
  if (state?.availability === "deleted") return Trash;
  if (state?.availability === "restricted") return Lock;
  return state?.nodeType === "FOLDER" ? CONTENT_ICONS.FOLDER : iconForUrn(urn);
}
