import React, { useMemo } from "react";
import { Tag as TagIcon } from "phosphor-react-native";
import { router } from "expo-router";
import { ActionSheet } from "@shared/components/ActionSheet";
import { ColorDot } from "@shared/components/ColorDot";
import { EmptyState } from "@shared/components/EmptyState";
import { HEADER_ICONS } from "@shared/components/headerIcons";
import { ListRow } from "@shared/components/ListRow";
import { LoadingState } from "@shared/components/LoadingState";
import { NoMatches } from "@shared/components/NoMatches";
import { ScreenList } from "@shared/components/ScreenList";
import { useDebouncedValue } from "@shared/hooks/useDebouncedValue";
import { usePullRefresh } from "@shared/hooks/usePullRefresh";
import { useSheetTarget } from "@shared/hooks/useSheetTarget";
import { alertFailure } from "@shared/lib/alertFailure";
import { confirmDestructive } from "@shared/lib/confirmDestructive";
import type { UrnType } from "@shared/lib/contentTypes";
import { readState } from "@shared/lib/failedRead";
import { ActiveTypeFilter, NothingOfType } from "@features/library/components/TypeFilter";
import { toContentTypes } from "@features/library/libraryTypes";
import type { SerializedTag } from "@features/tags/tagSerializer";
import { useTagMutations, useTags } from "@features/tags/useTags";

const SEARCH_DEBOUNCE_MS = 200;

type TagsListProps = {
  types: UrnType[];
  onClear: () => void;
  search: string;
  onNew: () => void;
  onEdit: (tag: SerializedTag) => void;
};

/** Every tag of the organization with the number of things that have it. */
export function TagsList({ types, onClear, search, onNew, onEdit }: TagsListProps) {
  const tags = useTags(
    useDebouncedValue(search, SEARCH_DEBOUNCE_MS),
    useMemo(() => toContentTypes(types), [types]),
  );
  const { mutate: removeTag } = useTagMutations().remove;
  const actions = useSheetTarget<SerializedTag>();
  const rows = tags.data ?? [];
  const query = search.trim();

  const openTag = (tag: SerializedTag) =>
    router.push({
      pathname: "/library/tags/[id]",
      params: {
        id: tag.id,
        name: tag.name,
        count: String(tag.usageCount),
        description: tag.description,
      },
    } as any);

  const confirmDelete = (tag: SerializedTag) =>
    confirmDestructive({
      title: "Delete tag",
      message: `"${tag.name}" will be taken off everything that has it.`,
      confirmLabel: "Delete tag",
      onConfirm: () =>
        removeTag(tag.id, {
          onError: alertFailure("Could not delete", "The tag was not deleted."),
        }),
    });

  const refresh = usePullRefresh(tags.refetch);

  return (
    <>
      <ScreenList
        data={rows}
        keyExtractor={(tag) => tag.id}
        renderItem={({ item: tag }) => (
          <ListRow
            leading={<ColorDot color={tag.color} />}
            title={tag.name}
            value={tag.usageCount.toLocaleString("en-US")}
            accessibilityLabel={`${tag.name}, ${itemsWith(tag)}`}
            onPress={() => openTag(tag)}
            onLongPress={() => actions.open(tag)}
            onMore={() => actions.open(tag)}
          />
        )}
        ListHeaderComponent={<ActiveTypeFilter selected={types} onClear={onClear} />}
        state={readState(tags)}
        loading={<LoadingState leading="none" />}
        onRetry={() => void tags.refetch()}
        empty={
          query ? (
            <NoMatches
              query={query}
              action={types.length > 0 ? { label: "Show all", onPress: onClear } : undefined}
            />
          ) : types.length > 0 ? (
            <NothingOfType onClear={onClear} />
          ) : (
            <EmptyState
              icon={TagIcon}
              title="No tags yet"
              text="A tag brings notes, files, events and tasks together."
              action={{ label: "New tag", onPress: onNew }}
            />
          )
        }
        refresh={refresh}
      />

      <ActionSheet
        visible={actions.visible}
        onClose={actions.close}
        title={actions.target?.name ?? ""}
        subtitle={
          actions.target ? actions.target.description || itemsWith(actions.target) : undefined
        }
        leading={actions.target ? <ColorDot color={actions.target.color} /> : undefined}
        actions={[
          {
            icon: HEADER_ICONS.edit,
            label: "Edit",
            onPress: () => actions.target && onEdit(actions.target),
          },
          {
            icon: HEADER_ICONS.trash,
            label: "Delete",
            isDanger: true,
            onPress: () => actions.target && confirmDelete(actions.target),
          },
        ]}
      />
    </>
  );
}

function itemsWith(tag: SerializedTag): string {
  return tag.usageCount === 1 ? "1 item" : `${tag.usageCount.toLocaleString("en-US")} items`;
}
