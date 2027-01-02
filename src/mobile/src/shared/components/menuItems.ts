import { Alert } from "react-native";
import * as Clipboard from "expo-clipboard";
import { HEADER_ICONS } from "@shared/components/headerIcons";
import type { HeaderAction } from "@shared/components/screenHeaderTypes";

/**
 * The URN for a mention inside of Uniffy. It is no web address. For the header menu of a page and
 * for the action sheet of a row.
 */
export function referenceLinkItem(reference: string) {
  return {
    key: "copy-reference",
    label: "Copy reference link",
    icon: HEADER_ICONS.reference,
    onPress: () => {
      void Clipboard.setStringAsync(reference);
      Alert.alert("Copied", "The reference link is on the clipboard.");
    },
  };
}

/** For the header menu of a page and for the action sheet of a row. */
export function bookmarkItem(bookmarked: boolean, onToggle: () => void) {
  return {
    key: "bookmark",
    label: bookmarked ? "Remove bookmark" : "Bookmark",
    icon: HEADER_ICONS.bookmark,
    onPress: onToggle,
  };
}

/** Last action of a header, on screens without a control row for a `FilterButton`. */
export function filterAction(
  count: number,
  target: Pick<HeaderAction, "onPress" | "menu">,
): HeaderAction {
  return {
    key: "filter",
    label: "Filter",
    icon: HEADER_ICONS.filter,
    active: count > 0,
    badge: count,
    ...target,
  };
}

export function selectAllLabel(allSelected: boolean): string {
  return allSelected ? "Select none" : "Select all";
}

/** The only action of a header while items are being selected. The rest is in the action bar. */
export function selectAllAction(allSelected: boolean, onPress: () => void): HeaderAction {
  return {
    key: "select-all",
    label: selectAllLabel(allSelected),
    icon: HEADER_ICONS.selectAll,
    active: allSelected,
    onPress,
  };
}
