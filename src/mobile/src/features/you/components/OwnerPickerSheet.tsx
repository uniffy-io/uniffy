import React, { useState } from "react";
import { StyleSheet, View } from "react-native";
import { FormNotice } from "@shared/components/FormNotice";
import { ownerListNote } from "@features/you/accountDeletionForm";
import type { DeletionOrganization, OwnerCandidate } from "@features/you/accountDeletionSerializer";
import { useOwnerCandidates } from "@features/you/useAccountDeletion";
import { AppText } from "@shared/components/AppText";
import { Avatar } from "@shared/components/Avatar";
import { BottomSheet } from "@shared/components/BottomSheet";
import { EmptyState } from "@shared/components/EmptyState";
import { ErrorState } from "@shared/components/ErrorState";
import { LoadingState } from "@shared/components/LoadingState";
import { SheetHeader } from "@shared/components/SheetHeader";
import { SheetRow } from "@shared/components/SheetRow";
import { SheetScroll } from "@shared/components/SheetScroll";
import { SheetSearchBar } from "@shared/components/SheetSearchBar";
import { GUTTER, SPACE } from "@theme/tokens";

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
    <BottomSheet visible={visible} onClose={handleClose} style={styles.sheet}>
      <SheetHeader
        title="Choose a new owner"
        busy={busy}
        actions={[
          {
            label: "Transfer",
            disabled: !selected || busy,
            onPress: () => selected && onTransfer(selected),
          },
        ]}
      />
      <View style={styles.intro}>
        <AppText variant="callout" tone="secondary" accessibilityLiveRegion="polite">
          {selected
            ? `${selected.name} becomes the owner of ${organizationName}. You stay on as an admin.`
            : `Pick the person who takes over ${organizationName}.`}
        </AppText>
        {error ? <FormNotice>{error}</FormNotice> : null}
      </View>

      <SheetSearchBar
        value={query}
        onChangeText={setQuery}
        placeholder="Search members"
        autoCapitalize="none"
      />

      <SheetScroll>
        {note && rows.length > 0 ? (
          <AppText variant="footnote" tone="secondary" style={styles.note}>
            {note}
          </AppText>
        ) : null}
        {rows.map((candidate) => (
          <SheetRow
            key={candidate.userId}
            title={candidate.name}
            subtitle={`${candidate.roleLabel}, ${candidate.email}`}
            leading={<Avatar name={candidate.name} avatarUrl={candidate.avatarUrl} size={40} />}
            selected={selected?.userId === candidate.userId}
            onPress={() => setSelected(candidate)}
          />
        ))}
        {candidates.isPending ? (
          <LoadingState rows={5} leading="person" />
        ) : candidates.isError ? (
          <ErrorState
            title="Members could not be loaded"
            onRetry={() => void candidates.refetch()}
            retrying={candidates.isFetching}
          />
        ) : note && rows.length === 0 ? (
          <EmptyState title="Nobody to choose" text={note} />
        ) : null}
      </SheetScroll>
    </BottomSheet>
  );
}

const styles = StyleSheet.create({
  sheet: { height: "80%" },
  intro: { gap: SPACE.md, paddingHorizontal: GUTTER, paddingBottom: SPACE.md },
  note: { paddingHorizontal: GUTTER, paddingBottom: SPACE.sm },
});
