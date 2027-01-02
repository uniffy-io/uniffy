import React, { useMemo, useState } from "react";
import { FlatList, StyleSheet, View } from "react-native";
import { AppText } from "@shared/components/AppText";
import { Avatar } from "@shared/components/Avatar";
import { BottomSheet } from "@shared/components/BottomSheet";
import { Button } from "@shared/components/Button";
import { NoMatches } from "@shared/components/NoMatches";
import { SheetHeader } from "@shared/components/SheetHeader";
import { SheetRow } from "@shared/components/SheetRow";
import { SheetSearchBar } from "@shared/components/SheetSearchBar";
import { PeopleState } from "@shared/directory/PeopleState";
import type { DirectorySubject } from "@shared/directory/directorySerializer";
import { usePickerRows } from "@shared/directory/usePickerRows";
import { GUTTER, SPACE } from "@theme/tokens";
import { GROUP_DM_MAX_PARTICIPANTS, NEW_DM_MAX_RECIPIENTS } from "@features/chat/chatLimits";
import { selfConversationLabel } from "@features/chat/chatSerializer";

export function NewDmSheet({
  visible,
  pending,
  self,
  onClose,
  onCreate,
}: {
  visible: boolean;
  pending: boolean;
  self: DirectorySubject;
  onClose: () => void;
  onCreate: (userIds: string[]) => void;
}) {
  const currentUserId = self.id;
  const [search, setSearch] = useState("");
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const { rows, isLoading, failed, retry, searching, notePick } = usePickerRows({
    query: search,
    selectedIds: useMemo(
      () => [...selected].filter((id) => id !== currentUserId),
      [selected, currentUserId],
    ),
    enabled: visible,
  });
  // Suggestions leave the caller out, and their own conversation starts from this list.
  const waiting = (isLoading || failed) && rows.rest.length === 0;
  const users = searching ? rows.rest : [self, ...rows.selected, ...rows.rest];

  // Picking yourself alone opens your own conversation; beside others you are implicit.
  const recipientCount = [...selected].filter((id) => id !== currentUserId).length;
  const atCap = recipientCount >= NEW_DM_MAX_RECIPIENTS;

  const toggleUser = (id: string) =>
    setSelected((prev) => {
      const next = new Set(prev);
      const others = [...prev].filter((selectedId) => selectedId !== currentUserId).length;
      if (next.has(id)) next.delete(id);
      else if (id === currentUserId || others < NEW_DM_MAX_RECIPIENTS) next.add(id);
      return next;
    });

  return (
    <BottomSheet visible={visible} onClose={onClose} style={{ height: "80%" }}>
      <SheetHeader title="New message" />
      <SheetSearchBar value={search} onChangeText={setSearch} placeholder="Search people" />
      {atCap ? (
        <AppText variant="footnote" tone="secondary" style={styles.cap}>
          Group chats hold {GROUP_DM_MAX_PARTICIPANTS} people. Create a channel for more.
        </AppText>
      ) : null}
      <FlatList
        data={users}
        keyExtractor={(user) => user.id}
        keyboardShouldPersistTaps="handled"
        style={styles.list}
        renderItem={({ item }) => {
          const active = selected.has(item.id);
          const isSelf = item.id === currentUserId;
          return (
            <SheetRow
              leading={<Avatar name={item.name} avatarUrl={item.avatarUrl} size={40} />}
              title={isSelf ? selfConversationLabel(item.name) : item.name}
              subtitle={item.email}
              selected={active}
              disabled={atCap && !active && !isSelf}
              onPress={() => {
                if (!active && !isSelf) notePick(item);
                toggleUser(item.id);
              }}
            />
          );
        }}
        ListEmptyComponent={
          waiting ? null : <NoMatches text="Try another name or email address." />
        }
        ListFooterComponent={
          waiting ? (
            <PeopleState failed={failed} onRetry={retry} part={users.length > 0} />
          ) : undefined
        }
      />
      <View style={styles.footer}>
        <Button
          full
          label={recipientCount > 1 ? `Start group chat with ${recipientCount}` : "Start chat"}
          disabled={selected.size === 0}
          busy={pending}
          onPress={() => {
            onCreate([...selected]);
            setSelected(new Set());
            setSearch("");
          }}
        />
      </View>
    </BottomSheet>
  );
}

const styles = StyleSheet.create({
  cap: { paddingHorizontal: GUTTER, paddingBottom: SPACE.sm },
  list: { flex: 1 },
  footer: { paddingHorizontal: GUTTER, paddingTop: SPACE.md },
});
