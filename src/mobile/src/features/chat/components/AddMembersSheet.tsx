import React, { useMemo, useState } from "react";
import { ScrollView, StyleSheet, View } from "react-native";
import { Avatar } from "@shared/components/Avatar";
import { BottomSheet } from "@shared/components/BottomSheet";
import { Button } from "@shared/components/Button";
import { NoMatches } from "@shared/components/NoMatches";
import { PartState } from "@shared/components/PartState";
import { SheetHeader } from "@shared/components/SheetHeader";
import { SheetRow } from "@shared/components/SheetRow";
import { SheetSearchBar } from "@shared/components/SheetSearchBar";
import { PeopleState } from "@shared/directory/PeopleState";
import type { DirectorySubject } from "@shared/directory/directorySerializer";
import { usePickerRows } from "@shared/directory/usePickerRows";
import { tellIfOffline } from "@shared/lib/alertFailure";
import { GUTTER, SPACE } from "@theme/tokens";
import type { SerializedAgent } from "@features/agents/agentSerializer";
import type { useAgents } from "@features/agents/useAgents";
import type { ChatMemberSubject } from "@features/chat/useChatMutations";

const NO_AGENTS: SerializedAgent[] = [];

type Candidate = { id: string; name: string; person?: DirectorySubject; emoji?: string };

export function AddMembersSheet({
  visible,
  agents: agentsQuery,
  existingIds,
  onClose,
  onAdd,
}: {
  visible: boolean;
  agents: ReturnType<typeof useAgents>;
  existingIds: string[];
  onClose: () => void;
  onAdd: (subjects: ChatMemberSubject[]) => void;
}) {
  const agents = agentsQuery.data ?? NO_AGENTS;
  const [search, setSearch] = useState("");
  const [selected, setSelected] = useState<Set<string>>(new Set());

  const existing = useMemo(() => new Set(existingIds), [existingIds]);
  const agentIds = useMemo(() => new Set(agents.map((agent) => agent.id)), [agents]);
  const { rows, isLoading, failed, retry, notePick } = usePickerRows({
    query: search,
    selectedIds: useMemo(
      () => [...selected].filter((id) => !agentIds.has(id)),
      [selected, agentIds],
    ),
    enabled: visible,
    notSuggested: existingIds,
  });
  const matchingAgents = useMemo(() => {
    const q = search.trim().toLowerCase();
    return agents.filter(
      (agent) => !existing.has(agent.id) && agent.name.toLowerCase().includes(q),
    );
  }, [agents, existing, search]);
  // People first, then agents, so the order does not change while picking.
  const candidates: Candidate[] = [
    ...[...rows.selected, ...rows.rest].map((person) => ({
      id: person.id,
      name: person.name,
      person,
    })),
    ...matchingAgents.map(({ id, name, avatarEmoji }) => ({ id, name, emoji: avatarEmoji })),
  ];

  const waiting = (isLoading || failed) && rows.rest.length === 0;

  const toggle = (id: string) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const submit = () => {
    if (tellIfOffline("Could not add members")) return;
    onAdd([...selected].map((id) => ({ kind: agentIds.has(id) ? "AGENT" : "USER", id })));
    setSelected(new Set());
    setSearch("");
  };

  return (
    <BottomSheet visible={visible} onClose={onClose}>
      <SheetHeader title="Add members" />
      <SheetSearchBar value={search} onChangeText={setSearch} placeholder="Search people" />
      <ScrollView keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}>
        {candidates.map((candidate) => {
          const isMember = existing.has(candidate.id);
          const active = selected.has(candidate.id);
          return (
            <SheetRow
              key={candidate.id}
              leading={
                candidate.person ? (
                  <Avatar name={candidate.name} avatarUrl={candidate.person.avatarUrl} size={40} />
                ) : (
                  <Avatar name={candidate.name} emoji={candidate.emoji} isAgent size={40} />
                )
              }
              title={candidate.name}
              subtitle={isMember ? "Already a member" : candidate.person ? undefined : "Agent"}
              selected={active}
              disabled={isMember}
              onPress={() => {
                if (candidate.person && !active) notePick(candidate.person);
                toggle(candidate.id);
              }}
            />
          );
        })}
        {waiting ? (
          <PeopleState failed={failed} onRetry={retry} part={candidates.length > 0} />
        ) : candidates.length === 0 ? (
          <NoMatches text="Try another name." />
        ) : null}
        {waiting ? null : <PartState query={agentsQuery} what="Agents" quiet />}
      </ScrollView>
      <View style={styles.footer}>
        <Button
          full
          label={selected.size > 0 ? `Add ${selected.size}` : "Add"}
          disabled={selected.size === 0}
          onPress={submit}
        />
      </View>
    </BottomSheet>
  );
}

const styles = StyleSheet.create({
  footer: { paddingHorizontal: GUTTER, paddingTop: SPACE.md },
});
