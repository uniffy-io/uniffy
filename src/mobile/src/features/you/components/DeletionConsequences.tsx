import React from "react";
import { StyleSheet, View } from "react-native";
import {
  ERASED_ITEMS,
  FORMER_ORGANIZATIONS_NOTE,
  KEPT_CONNECTIONS_NOTE,
  KEPT_ITEMS,
  keptConnections,
  leavingNote,
  paidPlanNote,
} from "@features/you/accountDeletionReview";
import type { AccountDeletionPreview } from "@features/you/accountDeletionSerializer";
import { AppText } from "@shared/components/AppText";
import { ListGroup } from "@shared/components/ListGroup";
import { ListRow } from "@shared/components/ListRow";
import { useTheme } from "@shared/hooks/useTheme";
import { SPACE } from "@theme/tokens";

type Row = { title: string; meta?: string; detail?: string | null };

/** What deleting the account does, read before anything is asked. */
export function DeletionConsequences({ preview }: { preview: AccountDeletionPreview }) {
  return (
    <>
      <BulletGroup title="What is erased" items={ERASED_ITEMS} />
      <BulletGroup title="What stays" items={KEPT_ITEMS} />
      <RowGroup
        title="Organizations deleted with your account"
        note="You are the only member, so these organizations and everything in them are erased with your account."
        rows={preview.erased.map((organization) => ({
          title: organization.name,
          meta: organization.roleLabel,
          detail: paidPlanNote(organization, preview),
        }))}
        danger
      />
      <RowGroup
        title="Organizations you leave"
        note={leavingNote(preview)}
        rows={preview.leaving.map((organization) => ({
          title: organization.name,
          meta: organization.roleLabel,
          detail: organization.authoredContentKept
            ? "Keeps the messages and comments of its members."
            : null,
        }))}
      />
      <RowGroup
        title="Organizations you left earlier"
        note={FORMER_ORGANIZATIONS_NOTE}
        rows={preview.formerOrganizationNames.map((title) => ({ title }))}
      />
      <RowGroup
        title="Connections that keep working"
        note={KEPT_CONNECTIONS_NOTE}
        rows={keptConnections(preview).map(({ name, organizationName }) => ({
          title: name,
          meta: organizationName,
        }))}
      />
    </>
  );
}

function BulletGroup({ title, items }: { title: string; items: string[] }) {
  const T = useTheme();
  return (
    <ListGroup title={title}>
      <View style={styles.bullets}>
        {items.map((item) => (
          <View key={item} style={styles.bulletRow}>
            <View style={[styles.bullet, { backgroundColor: T.textDim }]} />
            <AppText variant="callout" style={styles.bulletText}>
              {item}
            </AppText>
          </View>
        ))}
      </View>
    </ListGroup>
  );
}

function RowGroup({
  title,
  note,
  rows,
  danger = false,
}: {
  title: string;
  note: string;
  rows: Row[];
  danger?: boolean;
}) {
  if (rows.length === 0) return null;
  return (
    <ListGroup title={title} footer={note}>
      {rows.map((row, index) => (
        <ListRow
          // Two organizations can share a name, and so can two connections.
          key={`${index}:${row.title}`}
          title={row.title}
          titleLines={2}
          meta={row.meta}
          subtitle={row.detail ?? undefined}
          subtitleLines={4}
          destructive={danger}
        />
      ))}
    </ListGroup>
  );
}

const styles = StyleSheet.create({
  bullets: { padding: SPACE.lg, gap: SPACE.md },
  bulletRow: { flexDirection: "row", gap: SPACE.md },
  bullet: { width: 5, height: 5, borderRadius: 3, marginTop: SPACE.sm },
  bulletText: { flex: 1 },
});
