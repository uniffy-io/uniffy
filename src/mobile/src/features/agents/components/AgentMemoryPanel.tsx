import React, { useMemo, useState } from "react";
import { Alert, StyleSheet, View } from "react-native";
import { Brain, PushPin, PushPinSlash } from "phosphor-react-native";
import { MemoryCategory, MemoryScope } from "@uniffy/proto/agents/v1/memories_pb";
import { useAuth } from "@core/providers/AuthContext";
import { ActionSheet, type ActionItem } from "@shared/components/ActionSheet";
import { AppText } from "@shared/components/AppText";
import { Chip } from "@shared/components/Chip";
import { EmptyState } from "@shared/components/EmptyState";
import { ErrorState } from "@shared/components/ErrorState";
import { HEADER_ICONS } from "@shared/components/headerIcons";
import { ListRow } from "@shared/components/ListRow";
import { LoadingState } from "@shared/components/LoadingState";
import { NoMatches } from "@shared/components/NoMatches";
import { SheetHeader } from "@shared/components/SheetHeader";
import { SheetScroll } from "@shared/components/SheetScroll";
import { SheetSearchBar } from "@shared/components/SheetSearchBar";
import { TextField } from "@shared/components/TextField";
import { useTheme } from "@shared/hooks/useTheme";
import { GUTTER, SPACE } from "@theme/tokens";
import { useMemories, useMemoryMutations } from "@features/agents/useMemories";
import {
  CATEGORY_LABELS,
  EDITABLE_CATEGORIES,
  type MemorySubject,
  type SerializedMemory,
} from "@features/agents/memorySerializer";

const EXPANDED_LINES = 100;

interface DraftState {
  memory: SerializedMemory | null;
  key: string;
  description: string;
  content: string;
  category: MemoryCategory;
}

const BLANK_DRAFT: DraftState = {
  memory: null,
  key: "",
  description: "",
  content: "",
  category: MemoryCategory.FACTS,
};

/**
 * What an agent remembers in this conversation. A 1:1 agent DM shows the
 * caller's own store, shared by every agent they talk to; a channel shows the
 * shared channel bucket. Fills the sheet around it.
 */
export function AgentMemoryPanel({
  subject,
  isModerator,
  enabled,
}: {
  subject: MemorySubject;
  /** Channel buckets are moderated; a personal bucket is always the owner's. */
  isModerator: boolean;
  /** Fetching is deferred until the section is actually open. */
  enabled: boolean;
}) {
  const { user } = useAuth();
  const memoriesQuery = useMemories(subject, enabled);
  const { create, update, remove, setPinned } = useMemoryMutations(subject);
  const [search, setSearch] = useState("");
  const [draft, setDraft] = useState<DraftState | null>(null);
  const [selected, setSelected] = useState<SerializedMemory | null>(null);

  const isPersonal = subject.scope === MemoryScope.USER;
  const canPin = isPersonal || isModerator;
  const canMutate = (memory: SerializedMemory) =>
    isPersonal || isModerator || memory.createdByUserId === user?.id;

  const memories = useMemo(() => {
    const q = search.trim().toLowerCase();
    const all = memoriesQuery.data ?? [];
    if (!q) return all;
    return all.filter(
      (m) =>
        m.key.toLowerCase().includes(q) ||
        m.description.toLowerCase().includes(q) ||
        m.content.toLowerCase().includes(q),
    );
  }, [memoriesQuery.data, search]);

  const confirmDelete = (memory: SerializedMemory) => {
    Alert.alert("Forget this memory?", memory.description || memory.key, [
      { text: "Cancel", style: "cancel" },
      { text: "Forget memory", style: "destructive", onPress: () => remove.mutate(memory.id) },
    ]);
  };

  const saveDraft = () => {
    if (!draft) return;
    const description = draft.description.trim();
    const content = draft.content.trim();
    if (!content || !description) return;
    if (draft.memory) {
      update.mutate(
        { memoryId: draft.memory.id, content, description, category: draft.category },
        { onSuccess: () => setDraft(null) },
      );
      return;
    }
    const key = draft.key.trim();
    if (!key) return;
    create.mutate(
      { key, content, description, category: draft.category },
      { onSuccess: () => setDraft(null) },
    );
  };

  if (draft) {
    const saving = create.isPending || update.isPending;
    const complete =
      !!draft.description.trim() &&
      !!draft.content.trim() &&
      (!!draft.memory || !!draft.key.trim());
    return (
      <>
        <SheetHeader
          title={draft.memory ? "Edit memory" : "New memory"}
          busy={saving}
          actions={[
            { label: "Cancel", tone: "muted", onPress: () => setDraft(null) },
            { label: "Save", onPress: saveDraft, disabled: saving || !complete },
          ]}
        />
        <SheetScroll contentContainerStyle={styles.form}>
          {draft.memory ? null : (
            <TextField
              label="Key"
              value={draft.key}
              onChangeText={(key) => setDraft({ ...draft, key })}
              placeholder="short-identifier"
              autoCapitalize="none"
              autoCorrect={false}
            />
          )}
          <TextField
            label="Description"
            value={draft.description}
            onChangeText={(description) => setDraft({ ...draft, description })}
            help="One line the agent uses to decide when this matters."
          />
          <TextField
            label="Content"
            value={draft.content}
            onChangeText={(content) => setDraft({ ...draft, content })}
            placeholder="What to remember"
            multiline
          />
          <View style={styles.category}>
            <AppText variant="footnote" weight="semibold" tone="secondary">
              Category
            </AppText>
            <View style={styles.chips}>
              {EDITABLE_CATEGORIES.map((category) => (
                <Chip
                  key={category}
                  label={CATEGORY_LABELS[category]}
                  selected={draft.category === category}
                  onPress={() => setDraft({ ...draft, category })}
                />
              ))}
            </View>
          </View>
        </SheetScroll>
      </>
    );
  }

  const actionsOf = (memory: SerializedMemory): ActionItem[] => [
    ...(canPin
      ? [
          {
            icon: memory.pinned ? PushPinSlash : HEADER_ICONS.pin,
            label: memory.pinned ? "Unpin" : "Pin",
            onPress: () => setPinned.mutate({ memoryId: memory.id, pinned: !memory.pinned }),
          },
        ]
      : []),
    ...(canMutate(memory)
      ? [
          {
            icon: HEADER_ICONS.edit,
            label: "Edit",
            onPress: () =>
              setDraft({
                memory,
                key: memory.key,
                description: memory.description,
                content: memory.content,
                category: memory.category,
              }),
          },
          {
            icon: HEADER_ICONS.trash,
            label: "Forget",
            isDanger: true,
            onPress: () => confirmDelete(memory),
          },
        ]
      : []),
  ];

  return (
    <>
      <SheetHeader
        title="Agent memory"
        actions={isPersonal ? [{ label: "New", onPress: () => setDraft(BLANK_DRAFT) }] : undefined}
      />
      <SheetSearchBar value={search} onChangeText={setSearch} placeholder="Search memories" />
      {memoriesQuery.isPending ? (
        <LoadingState rows={4} leading="none" />
      ) : memoriesQuery.isError ? (
        <ErrorState
          onRetry={() => void memoriesQuery.refetch()}
          retrying={memoriesQuery.isFetching}
        />
      ) : memories.length === 0 ? (
        search ? (
          <NoMatches />
        ) : (
          <EmptyState
            icon={Brain}
            title="Nothing remembered yet"
            text={
              isPersonal
                ? "Agents write here what they learn about you in your chats."
                : "Agents write here what they learn in this channel."
            }
          />
        )
      ) : (
        <SheetScroll>
          {memories.map((memory) => (
            <MemoryRow
              key={memory.id}
              memory={memory}
              onMore={actionsOf(memory).length > 0 ? () => setSelected(memory) : undefined}
            />
          ))}
        </SheetScroll>
      )}
      <ActionSheet
        visible={!!selected}
        onClose={() => setSelected(null)}
        title={selected ? selected.description || selected.key : ""}
        actions={selected ? actionsOf(selected) : []}
      />
    </>
  );
}

function MemoryRow({ memory, onMore }: { memory: SerializedMemory; onMore?: () => void }) {
  const T = useTheme();
  const [expanded, setExpanded] = useState(false);
  const author = memory.createdByAgentName || memory.createdByName;
  const category = CATEGORY_LABELS[memory.category] ?? "Unspecified";
  const lines = expanded ? EXPANDED_LINES : 2;

  return (
    <ListRow
      title={memory.description || memory.key}
      titleLines={lines}
      subtitle={memory.content}
      subtitleLines={lines}
      separator={false}
      onPress={() => setExpanded((open) => !open)}
      onLongPress={onMore}
      onMore={onMore}
    >
      <View style={styles.meta}>
        {memory.pinned ? <PushPin size={14} color={T.textDim} weight="fill" /> : null}
        <AppText variant="footnote" tone="secondary" numberOfLines={1}>
          {author ? `${category}, by ${author}` : category}
        </AppText>
      </View>
    </ListRow>
  );
}

const styles = StyleSheet.create({
  form: { paddingHorizontal: GUTTER, paddingBottom: SPACE.xl, gap: SPACE.lg },
  category: { gap: SPACE.sm },
  chips: { flexDirection: "row", flexWrap: "wrap", gap: SPACE.sm },
  meta: { flexDirection: "row", alignItems: "center", gap: SPACE.xs, marginTop: SPACE.xxs },
});
