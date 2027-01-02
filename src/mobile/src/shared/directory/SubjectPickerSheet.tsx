import React, { useState } from "react";
import { StyleSheet, View } from "react-native";
import { AppText } from "@shared/components/AppText";
import { Avatar } from "@shared/components/Avatar";
import { BottomSheet } from "@shared/components/BottomSheet";
import { SheetHeader } from "@shared/components/SheetHeader";
import { SheetSearchBar } from "@shared/components/SheetSearchBar";
import { SheetRow } from "@shared/components/SheetRow";
import { SheetScroll } from "@shared/components/SheetScroll";
import { SheetSectionLabel } from "@shared/components/SheetSection";
import { PeopleState } from "@shared/directory/PeopleState";
import type { DirectorySubject } from "@shared/directory/directorySerializer";
import type { PickerPinnedRow } from "@shared/directory/pickerRows";
import { usePickerRows } from "@shared/directory/usePickerRows";
import { GUTTER, SPACE } from "@theme/tokens";

export type { PickerPinnedRow } from "@shared/directory/pickerRows";

const AVATAR = 40;

/**
 * Multi-select over org members (and groups). Before typing it lists the caller's ranked
 * colleagues; one character or more searches the whole organization on the server.
 */
export function SubjectPickerSheet({
  visible,
  onClose,
  title,
  selectedIds,
  onToggle,
  busy,
  pinned = [],
}: {
  visible: boolean;
  onClose: () => void;
  title: string;
  selectedIds: string[];
  onToggle: (subjectId: string) => void;
  busy?: boolean;
  /** Action rows above the list, such as "Assign to me" or "Unassigned". */
  pinned?: PickerPinnedRow[];
}) {
  const [query, setQuery] = useState("");
  const { rows, isLoading, failed, retry, searching, notePick } = usePickerRows({
    query,
    selectedIds,
    enabled: visible,
    pinned,
  });

  const handlePress = (subject: DirectorySubject) => {
    if (!selectedIds.includes(subject.id)) notePick(subject);
    onToggle(subject.id);
  };

  const handleClose = () => {
    setQuery("");
    onClose();
  };

  const renderSubject = (subject: DirectorySubject) => {
    const isGroup = subject.kind === "GROUP";
    const size = subject.memberCount ?? 0;
    return (
      <SheetRow
        key={`${subject.kind}:${subject.id}`}
        title={subject.name}
        subtitle={isGroup ? `${size} ${size === 1 ? "member" : "members"}` : subject.email}
        leading={
          <Avatar
            name={subject.name}
            avatarUrl={subject.avatarUrl}
            size={AVATAR}
            shape={isGroup ? "team" : "person"}
          />
        }
        selected={selectedIds.includes(subject.id)}
        onPress={() => handlePress(subject)}
      />
    );
  };

  const showPinned = !searching && query.trim() === "" && pinned.length > 0;
  const waiting = (isLoading || failed) && rows.rest.length === 0;
  const nobody = !waiting && rows.selected.length === 0 && rows.rest.length === 0;

  return (
    <BottomSheet
      visible={visible}
      onClose={handleClose}
      style={query.trim() ? styles.searching : undefined}
    >
      <SheetHeader title={title} busy={busy} />

      <SheetSearchBar
        value={query}
        onChangeText={setQuery}
        placeholder={"Search people"}
        autoCapitalize="none"
      />

      <SheetScroll>
        {showPinned &&
          pinned.map((row) => (
            <SheetRow
              key={`pinned:${row.id}`}
              title={row.label}
              leading={row.leading ? <View style={styles.mark}>{row.leading}</View> : undefined}
              selected={row.selected}
              onPress={row.onPress}
            />
          ))}
        {rows.selected.map(renderSubject)}
        {!searching && rows.rest.length > 0 && (
          <SheetSectionLabel title="Suggested" style={styles.label} />
        )}
        {rows.rest.map(renderSubject)}
        {waiting && (
          <PeopleState
            failed={failed}
            onRetry={retry}
            part={showPinned || rows.selected.length > 0}
          />
        )}
        {nobody && searching && (
          <AppText variant="subhead" tone="secondary" style={styles.nobody}>
            {`Nobody matches "${query.trim()}".`}
          </AppText>
        )}
      </SheetScroll>
    </BottomSheet>
  );
}

const styles = StyleSheet.create({
  // As wide as an avatar, so the labels line up with the names below.
  mark: { width: AVATAR, alignItems: "center" },
  // Results come and go while typing. A fixed height keeps the field in its place.
  searching: { height: "80%" },
  label: { paddingHorizontal: GUTTER, paddingTop: SPACE.md, paddingBottom: SPACE.xs },
  nobody: { paddingHorizontal: GUTTER, paddingVertical: SPACE.md },
});
