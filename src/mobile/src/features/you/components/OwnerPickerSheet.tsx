import React, { useState } from "react";
import { View, Text, ScrollView, StyleSheet, ActivityIndicator } from "react-native";
import { ownerListNote } from "@features/you/accountDeletionForm";
import type { DeletionOrganization, OwnerCandidate } from "@features/you/accountDeletionSerializer";
import { useOwnerCandidates } from "@features/you/useAccountDeletion";
import { AnnouncedText } from "@shared/components/AnnouncedText";
import { Avatar } from "@shared/components/Avatar";
import { BottomSheet } from "@shared/components/BottomSheet";
import { SheetHeader } from "@shared/components/SheetHeader";
import { SheetRow } from "@shared/components/SheetRow";
import { SheetSearchBar } from "@shared/components/SheetSearchBar";
import { useTheme } from "@shared/hooks/useTheme";
import { FONT } from "@theme/typography";

/**
 * Picks the member who takes over an organization. Choosing a row only selects it; the header
 * action commits, so a slip of the finger cannot hand an organization away.
 */
export function OwnerPickerSheet({
  visible,
  organization,
  busy,
  error,
  onTransfer,
  onClose,
}: {
  visible: boolean;
  /** The organization being handed over, which the session must be in. */
  organization: DeletionOrganization | null;
  busy: boolean;
  error: string | null;
  onTransfer: (candidate: OwnerCandidate) => void;
  onClose: () => void;
}) {
  const T = useTheme();
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<OwnerCandidate | null>(null);
  const candidates = useOwnerCandidates({
    organizationId: organization?.id ?? null,
    search: query,
    enabled: visible,
  });
  const rows = candidates.data?.candidates ?? [];
  const note = candidates.data
    ? ownerListNote(candidates.data, { searching: query.trim().length > 0 })
    : null;
  const organizationName = organization?.name ?? "the organization";

  const handleClose = () => {
    setQuery("");
    setSelected(null);
    onClose();
  };

  return (
    <BottomSheet visible={visible} onClose={handleClose}>
      <SheetHeader
        title="Choose a new owner"
        busy={busy}
        accentColor={T.accent}
        actions={[
          {
            label: "Transfer",
            disabled: !selected || busy,
            onPress: () => selected && onTransfer(selected),
          },
        ]}
      />
      <Text style={[styles.intro, { color: T.textDim }]}>
        {selected
          ? `${selected.name} becomes the owner of ${organizationName}. You stay on as an admin.`
          : `Pick the person who takes over ${organizationName}.`}
      </Text>
      {error ? (
        <AnnouncedText style={[styles.error, { color: T.red }]}>{error}</AnnouncedText>
      ) : null}

      <SheetSearchBar
        value={query}
        onChangeText={setQuery}
        placeholder="Search members"
        autoCapitalize="none"
      />

      {note && rows.length > 0 ? (
        <AnnouncedText style={[styles.intro, { color: T.textDim }]}>{note}</AnnouncedText>
      ) : null}

      <ScrollView style={styles.list} keyboardShouldPersistTaps="handled">
        {rows.map((candidate) => (
          <SheetRow
            key={candidate.userId}
            title={candidate.name}
            subtitle={`${candidate.roleLabel} - ${candidate.email}`}
            leading={<Avatar name={candidate.name} avatarUrl={candidate.avatarUrl} size={32} />}
            selected={selected?.userId === candidate.userId}
            accentColor={T.accent}
            onPress={() => setSelected(candidate)}
          />
        ))}
        {candidates.isPending ? (
          <View style={styles.state}>
            <ActivityIndicator size="small" color={T.accent} />
          </View>
        ) : candidates.isError ? (
          <AnnouncedText style={[styles.stateText, { color: T.textDim }]}>
            The members could not be loaded. Close this and try again.
          </AnnouncedText>
        ) : note && rows.length === 0 ? (
          <AnnouncedText style={[styles.stateText, { color: T.textDim }]}>{note}</AnnouncedText>
        ) : null}
      </ScrollView>
    </BottomSheet>
  );
}

const styles = StyleSheet.create({
  intro: {
    fontSize: 13,
    fontFamily: FONT.regular,
    lineHeight: 18,
    paddingHorizontal: 16,
    paddingBottom: 10,
  },
  error: {
    fontSize: 13,
    fontFamily: FONT.medium,
    lineHeight: 18,
    paddingHorizontal: 16,
    paddingBottom: 10,
  },
  list: { maxHeight: 360 },
  state: { padding: 16, alignItems: "center" },
  stateText: { fontSize: 14, fontFamily: FONT.regular, textAlign: "center", padding: 20 },
});
