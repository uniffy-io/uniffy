import React from "react";
import { FlatList, StyleSheet, View } from "react-native";
import { MagnifyingGlass } from "phosphor-react-native";
import { useUniffy, type ReferenceItem } from "@core/providers/UniffyContext";
import { ResultMark } from "@features/mentions/ResultMark";
import { REFERENCE_SCOPES } from "@features/search/searchScopes";
import type { SerializedSearchResult } from "@features/search/searchSerializer";
import { useResultLine } from "@features/search/useResultLine";
import { useSearch } from "@features/search/useSearch";
import { BottomSheet } from "@shared/components/BottomSheet";
import { ChipRow } from "@shared/components/ChipRow";
import { ControlRow } from "@shared/components/ControlRow";
import { EmptyState } from "@shared/components/EmptyState";
import { ErrorState } from "@shared/components/ErrorState";
import { ListRow } from "@shared/components/ListRow";
import { LoadingState } from "@shared/components/LoadingState";
import { NoMatches } from "@shared/components/NoMatches";
import { SearchField } from "@shared/components/SearchField";
import { SheetHeader } from "@shared/components/SheetHeader";
import { GUTTER, SPACE } from "@theme/tokens";

const MARK = 40;

/** The picker of the editor in front. A tap puts a reference at its cursor. */
export function ReferencePicker() {
  const { referencePickerOpen, referencePickerScope, closeReferencePicker, insertReference } =
    useUniffy();
  return (
    <ReferenceSheet
      visible={referencePickerOpen}
      scope={referencePickerScope}
      onClose={closeReferencePicker}
      onPick={insertReference}
    />
  );
}

/** Finds content to reference. A sheet with a field of its own holds one inside. */
export function ReferenceSheet({
  visible,
  scope = "all",
  onClose,
  onPick,
}: {
  visible: boolean;
  scope?: "all" | "files";
  onClose: () => void;
  onPick: (item: ReferenceItem) => void;
}) {
  const pick = (item: ReferenceItem) => {
    onPick(item);
    onClose();
  };
  return (
    <BottomSheet visible={visible} onClose={onClose} fill padBottom={false}>
      <PickerBody scope={scope} onPick={pick} />
    </BottomSheet>
  );
}

function PickerBody({
  scope,
  onPick,
}: {
  scope: "all" | "files";
  onPick: (item: ReferenceItem) => void;
}) {
  const { query, setQuery, results, isLoading, error, retry, activeFilter, setActiveFilter } =
    useSearch(scope);
  const searching = query.trim().length > 0;
  const lineOf = useResultLine(results);

  const renderResult = ({ item }: { item: SerializedSearchResult }) => (
    <ListRow
      leading={<ResultMark item={item} size={MARK} />}
      title={item.title}
      subtitle={lineOf(item)}
      separator={false}
      onPress={() => onPick({ label: item.title, urn: item.urn })}
    />
  );

  return (
    <>
      <SheetHeader title="Add a reference" />
      <View style={styles.search}>
        <SearchField
          value={query}
          onChangeText={setQuery}
          placeholder="Search everything"
          autoFocus
        />
      </View>
      <ControlRow>
        <ChipRow items={REFERENCE_SCOPES} value={activeFilter} onChange={setActiveFilter} />
      </ControlRow>
      <FlatList
        data={results}
        keyExtractor={(item) => item.urn}
        renderItem={renderResult}
        keyboardShouldPersistTaps="handled"
        style={styles.list}
        contentContainerStyle={styles.results}
        ListEmptyComponent={
          isLoading ? (
            <LoadingState />
          ) : error ? (
            <ErrorState onRetry={retry} />
          ) : searching ? (
            <NoMatches text="Try another word, or search in all domains." />
          ) : (
            <EmptyState
              icon={MagnifyingGlass}
              title="Find something to reference"
              text="People, notes, files, chats, events, tasks and agents."
            />
          )
        }
      />
    </>
  );
}

const styles = StyleSheet.create({
  search: { paddingHorizontal: GUTTER, paddingTop: SPACE.xs },
  list: { flex: 1 },
  results: { flexGrow: 1, paddingBottom: SPACE.xxxl },
});
