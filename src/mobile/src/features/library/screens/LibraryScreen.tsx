import React, { useContext, useState } from "react";
import { StyleSheet, View } from "react-native";
import { HeaderHeightContext } from "expo-router/react-navigation";
import { ControlRow } from "@shared/components/ControlRow";
import { FilterButton } from "@shared/components/FilterButton";
import { HEADER_ICONS } from "@shared/components/headerIcons";
import { Screen } from "@shared/components/Screen";
import { ScreenHeader } from "@shared/components/ScreenHeader";
import { ScreenStateContext, createScreenState } from "@shared/components/screenState";
import { SegmentedControl } from "@shared/components/SegmentedControl";
import { useSheetTarget } from "@shared/hooks/useSheetTarget";
import { useTheme } from "@shared/hooks/useTheme";
import type { UrnType } from "@shared/lib/contentTypes";
import { BookmarksList } from "@features/library/components/BookmarksList";
import { TagsList } from "@features/library/components/TagsList";
import { TypeFilterSheet } from "@features/library/components/TypeFilter";
import { BOOKMARK_FILTER_TYPES, TAG_FILTER_TYPES } from "@features/library/libraryTypes";
import { TagEditorSheet } from "@features/tags/components/TagEditorSheet";
import type { SerializedTag } from "@features/tags/tagSerializer";
import { isIOS } from "@theme/platform";

type LibraryTab = "bookmarks" | "tags";

const TABS: { value: LibraryTab; label: string }[] = [
  { value: "bookmarks", label: "Bookmarks" },
  { value: "tags", label: "Tags" },
];
const FILTER_TYPES = { bookmarks: BOOKMARK_FILTER_TYPES, tags: TAG_FILTER_TYPES };

export function LibraryScreen({ initialTab }: { initialTab: LibraryTab }) {
  const T = useTheme();
  const headerHeight = useContext(HeaderHeightContext) ?? 0;
  const [tab, setTab] = useState<LibraryTab>(initialTab);
  // Each list keeps its own choice of types.
  const [types, setTypes] = useState<Record<LibraryTab, UrnType[]>>({ bookmarks: [], tags: [] });
  const changeTypes = (next: UrnType[]) => setTypes((current) => ({ ...current, [tab]: next }));
  const clearTypes = () => changeTypes([]);
  const [filterOpen, setFilterOpen] = useState(false);
  const [search, setSearch] = useState("");
  const editor = useSheetTarget<{ tag: SerializedTag | null }>();
  const newTag = () => editor.open({ tag: null });
  // The tabs stay where they are, so the header keeps its color while a list scrolls below them.
  const [scroll] = useState(() => createScreenState("plain"));

  return (
    <Screen
      header={
        <ScreenHeader
          title="Library"
          search={
            tab === "tags"
              ? {
                  mode: "button",
                  placeholder: "Search tags",
                  value: search,
                  onChangeText: setSearch,
                }
              : undefined
          }
          actions={
            tab === "tags"
              ? [{ key: "new-tag", label: "New tag", icon: HEADER_ICONS.add, onPress: newTag }]
              : []
          }
        />
      }
    >
      <View
        style={[
          styles.tabs,
          { borderBottomColor: T.border },
          isIOS && { paddingTop: headerHeight },
        ]}
      >
        <ControlRow
          trailing={<FilterButton count={types[tab].length} onPress={() => setFilterOpen(true)} />}
        >
          <SegmentedControl
            items={TABS}
            value={tab}
            onChange={setTab}
            accessibilityLabel="Library"
          />
        </ControlRow>
      </View>
      <ScreenStateContext.Provider value={scroll}>
        {/* Both stay mounted, so each list keeps its place. */}
        <View style={tab === "bookmarks" ? styles.list : styles.hidden}>
          <BookmarksList types={types.bookmarks} onClear={clearTypes} />
        </View>
        <View style={tab === "tags" ? styles.list : styles.hidden}>
          <TagsList
            types={types.tags}
            onClear={clearTypes}
            search={search}
            onNew={newTag}
            onEdit={(tag) => editor.open({ tag })}
          />
        </View>
      </ScreenStateContext.Provider>

      <TypeFilterSheet
        visible={filterOpen}
        onClose={() => setFilterOpen(false)}
        types={FILTER_TYPES[tab]}
        selected={types[tab]}
        onChange={changeTypes}
      />
      <TagEditorSheet
        visible={editor.visible}
        tag={editor.target?.tag ?? null}
        onClose={editor.close}
      />
    </Screen>
  );
}

const styles = StyleSheet.create({
  tabs: { borderBottomWidth: StyleSheet.hairlineWidth },
  list: { flex: 1 },
  hidden: { display: "none" },
});
