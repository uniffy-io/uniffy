import { loadAsync } from "expo-font";
import { createValueStore, useStoreValue } from "@shared/lib/valueStore";

export const CONTENT_ICON_FONT = "ContentIcons";

const loaded = createValueStore(false);

/** A letter without its font is an empty box, so mentions have no icon before this is done. */
export function loadContentIconFont(): void {
  loadAsync({ [CONTENT_ICON_FONT]: require("../../../assets/fonts/ContentIcons.ttf") }).then(
    () => loaded.set(true),
    () => {},
  );
}

export function useContentIconFont(): boolean {
  return useStoreValue(loaded);
}
