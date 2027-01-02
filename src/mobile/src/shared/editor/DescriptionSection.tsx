import React, { useCallback, useState } from "react";
import { StyleSheet, View } from "react-native";
import { ListGroup } from "@shared/components/ListGroup";
import { ListRow } from "@shared/components/ListRow";
import { MarkdownRenderer } from "@shared/components/MarkdownRenderer";
import { SectionHeader } from "@shared/components/SectionHeader";
import type { MentionPlace } from "@shared/mentions/mentionLooks";
import { PersistenceChip, persistenceCopy } from "@shared/realtime/PersistenceChip";
import { RealtimePresence } from "@shared/realtime/RealtimePresence";
import { refusesEdits } from "@shared/realtime/protocol";
import type { LiveReading } from "@shared/realtime/useLiveReading";
import { GUTTER, SPACE } from "@theme/tokens";

/**
/**
 * The description on the page of a task or an event, and below it the rest of that page. It follows
 * the edits of others. Its blocks go straight into the scroll view, which keeps the place of
 * reading by them.
 */
export function DescriptionSection({
  reading: { content, session, status, persistence, tick },
  place,
  onEdit: openEditor,
  children,
}: {
  reading: LiveReading;
  place: MentionPlace;
  /** Opens the editor, for people who may edit. */
  onEdit?: () => void;
  /** Stands below the description, and waits until a long one is drawn. */
  children: React.ReactNode;
}) {
  // Without access the page itself goes, and it stays as it is while its person deletes the item.
  const isClosed = status === "access_lost";
  const isAtRisk = !isClosed && !!openEditor && !!session && !!persistenceCopy(persistence).alert;
  const onEdit = refusesEdits(status) && !isClosed ? undefined : openEditor;
  const isEmpty = !content.trim();
  const [isWhole, setIsWhole] = useState(isEmpty);
  const onWhole = useCallback(() => setIsWhole(true), []);
  const description =
    isEmpty && !isAtRisk ? (
      onEdit ? (
        <ListGroup style={styles.apart}>
          <ListRow title="Description" value="Add" chevron onPress={onEdit} />
        </ListGroup>
      ) : null
    ) : (
      <>
        <SectionHeader
          title="Description"
          aside={isAtRisk ? undefined : <RealtimePresence session={session} status={status} />}
          action={onEdit ? { label: "Edit", onPress: onEdit } : undefined}
          style={styles.header}
        />
        {isAtRisk ? (
          <View style={styles.block}>
            <PersistenceChip state={persistence} />
          </View>
        ) : null}
        <MarkdownRenderer
          content={content}
          place={place}
          blockStyle={styles.block}
          onTick={tick}
          onWhole={onWhole}
        />
      </>
    );
  return (
    <>
      {description}
      {isWhole || isEmpty ? children : null}
    </>
  );
}

const styles = StyleSheet.create({
  apart: { marginTop: SPACE.xxl },
  header: { marginTop: SPACE.xxl, marginBottom: SPACE.xs },
  block: { paddingHorizontal: GUTTER },
});
