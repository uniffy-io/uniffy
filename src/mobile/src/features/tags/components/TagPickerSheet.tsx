import React, { useState } from "react";
import { Alert, StyleSheet } from "react-native";
import { Plus, Tag as TagIcon } from "phosphor-react-native";
import { BottomSheet } from "@shared/components/BottomSheet";
import { EmptyState } from "@shared/components/EmptyState";
import { ErrorState } from "@shared/components/ErrorState";
import { LoadingState } from "@shared/components/LoadingState";
import { SheetHeader } from "@shared/components/SheetHeader";
import { SheetRow } from "@shared/components/SheetRow";
import { SheetScroll } from "@shared/components/SheetScroll";
import { SheetSearchBar } from "@shared/components/SheetSearchBar";
import { userFacingError } from "@shared/lib/userFacingError";
import { ColorDot } from "@shared/components/ColorDot";
import { TAG_COLORS, isTagName } from "@features/tags/tagSerializer";
import { useTags, useTagMutations } from "@features/tags/useTags";

export function TagPickerSheet({
  visible,
  onClose,
  selectedIds,
  onToggle,
  busy,
}: {
  visible: boolean;
  onClose: () => void;
  selectedIds: string[];
  onToggle: (tagId: string) => void;
  busy?: boolean;
}) {
  const [query, setQuery] = useState("");
  // Tags that are on when the sheet opens come first and stay there, so no row moves on a tap.
  const [firstIds, setFirstIds] = useState(selectedIds);
  const [wasVisible, setWasVisible] = useState(visible);
  if (visible !== wasVisible) {
    setWasVisible(visible);
    if (visible) {
      setQuery("");
      setFirstIds(selectedIds);
    }
  }

  const tags = useTags(query);
  const { create } = useTagMutations();
  const all = tags.data ?? [];
  const rows = [
    ...all.filter((tag) => firstIds.includes(tag.id)),
    ...all.filter((tag) => !firstIds.includes(tag.id)),
  ];

  const typed = query.trim();
  const canCreate =
    typed.length > 0 && !all.some((tag) => tag.name.toLowerCase() === typed.toLowerCase());

  const createTag = () =>
    create.mutate(
      { name: typed, color: TAG_COLORS[typed.length % TAG_COLORS.length].value },
      {
        onSuccess: ({ tag }) => {
          if (tag) onToggle(tag.id);
          setQuery("");
        },
        onError: (error) =>
          Alert.alert("Could not create tag", userFacingError(error, "The tag was not created.")),
      },
    );

  return (
    <BottomSheet visible={visible} onClose={onClose}>
      <SheetHeader title="Tags" busy={busy || create.isPending} />
      <SheetSearchBar
        value={query}
        onChangeText={setQuery}
        placeholder="Search or create a tag"
        autoCapitalize="none"
      />
      <SheetScroll style={styles.list}>
        {canCreate ? (
          <SheetRow
            icon={Plus}
            title={`Create "${typed}"`}
            subtitle={isTagName(typed) ? undefined : "The name needs a Latin letter or a digit"}
            disabled={create.isPending || !isTagName(typed)}
            onPress={createTag}
          />
        ) : null}
        {rows.map((tag) => (
          <SheetRow
            key={tag.id}
            leading={<ColorDot color={tag.color} />}
            title={tag.name}
            selected={selectedIds.includes(tag.id)}
            onPress={() => onToggle(tag.id)}
          />
        ))}
        {tags.isPending ? (
          <LoadingState rows={4} leading="none" part={canCreate} />
        ) : tags.isError && rows.length === 0 ? (
          <ErrorState onRetry={() => void tags.refetch()} retrying={tags.isRefetching} />
        ) : rows.length === 0 && !typed ? (
          <EmptyState
            icon={TagIcon}
            title="No tags yet"
            text="Type a name to create the first one."
          />
        ) : null}
      </SheetScroll>
    </BottomSheet>
  );
}

const styles = StyleSheet.create({ list: { maxHeight: 360 } });
