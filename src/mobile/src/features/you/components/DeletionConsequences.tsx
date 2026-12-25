import React from "react";
import { View, Text, StyleSheet } from "react-native";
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
import { useTheme } from "@shared/hooks/useTheme";
import { FONT } from "@theme/typography";

type Row = { title: string; meta?: string; detail?: string | null };

/** What deleting the account does, read before anything is asked. */
export function DeletionConsequences({ preview }: { preview: AccountDeletionPreview }) {
  return (
    <>
      <BulletCard label="WHAT IS ERASED" items={ERASED_ITEMS} />
      <BulletCard label="WHAT STAYS" items={KEPT_ITEMS} />
      <RowCard
        label="ORGANIZATIONS YOU LEAVE"
        note={leavingNote(preview)}
        rows={preview.leaving.map((organization) => ({
          title: organization.name,
          meta: organization.roleLabel,
          detail: organization.authoredContentKept
            ? "Keeps the messages and comments of its members."
            : null,
        }))}
      />
      <RowCard
        label="ORGANIZATIONS DELETED WITH YOUR ACCOUNT"
        note="You are the only member, so these organizations and everything in them are erased with your account."
        rows={preview.erased.map((organization) => ({
          title: organization.name,
          meta: organization.roleLabel,
          detail: paidPlanNote(organization, preview),
        }))}
        danger
      />
      <RowCard
        label="ORGANIZATIONS YOU LEFT EARLIER"
        note={FORMER_ORGANIZATIONS_NOTE}
        rows={preview.formerOrganizationNames.map((title) => ({ title }))}
      />
      <RowCard
        label="CONNECTIONS THAT KEEP WORKING"
        note={KEPT_CONNECTIONS_NOTE}
        rows={keptConnections(preview).map(({ name, organizationName }) => ({
          title: name,
          meta: organizationName,
        }))}
      />
    </>
  );
}

function BulletCard({ label, items }: { label: string; items: string[] }) {
  const T = useTheme();
  return (
    <View style={styles.section}>
      <Text style={[styles.sectionLabel, { color: T.textDim }]}>{label}</Text>
      <View
        style={[styles.card, styles.padded, { backgroundColor: T.surface, borderColor: T.border }]}
      >
        {items.map((item) => (
          <View key={item} style={styles.bulletRow}>
            <View style={[styles.bullet, { backgroundColor: T.textDim }]} />
            <Text style={[styles.bulletText, { color: T.text }]}>{item}</Text>
          </View>
        ))}
      </View>
    </View>
  );
}

function RowCard({
  label,
  note,
  rows,
  danger,
}: {
  label: string;
  note: string;
  rows: Row[];
  danger?: boolean;
}) {
  const T = useTheme();
  if (rows.length === 0) return null;
  return (
    <View style={styles.section}>
      <Text style={[styles.sectionLabel, { color: T.textDim }]}>{label}</Text>
      <View
        style={[
          styles.card,
          { backgroundColor: T.surface, borderColor: danger ? T.red + "66" : T.border },
        ]}
      >
        {rows.map(({ title, meta, detail }, index) => (
          <View
            // Two organizations can share a name, and so can two connections.
            key={`${index}:${title}`}
            style={[styles.row, { borderBottomColor: T.border }]}
          >
            <View style={styles.rowTitle}>
              <Text style={[styles.rowName, { color: T.textBright }]} numberOfLines={1}>
                {title}
              </Text>
              {meta ? (
                <Text style={[styles.rowMeta, { color: T.textDim }]} numberOfLines={1}>
                  {meta}
                </Text>
              ) : null}
            </View>
            {detail ? (
              <Text style={[styles.rowDetail, { color: danger ? T.red : T.text }]}>{detail}</Text>
            ) : null}
          </View>
        ))}
        <Text style={[styles.note, { color: danger ? T.red : T.textDim }]}>{note}</Text>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  section: { gap: 10 },
  sectionLabel: { fontSize: 11, fontFamily: FONT.semibold, letterSpacing: 0.8 },
  card: { borderRadius: 12, borderWidth: StyleSheet.hairlineWidth, overflow: "hidden" },
  padded: { padding: 14, gap: 10 },
  bulletRow: { flexDirection: "row", gap: 10 },
  bullet: { width: 5, height: 5, borderRadius: 3, marginTop: 7 },
  bulletText: { flex: 1, fontSize: 13, fontFamily: FONT.regular, lineHeight: 19 },
  row: {
    gap: 4,
    paddingHorizontal: 14,
    paddingVertical: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  rowTitle: { flexDirection: "row", alignItems: "center", gap: 12 },
  rowName: { flex: 1, fontSize: 14, fontFamily: FONT.medium },
  rowMeta: { flexShrink: 1, fontSize: 12, fontFamily: FONT.regular },
  rowDetail: { fontSize: 12, fontFamily: FONT.regular, lineHeight: 17 },
  note: {
    fontSize: 12,
    fontFamily: FONT.regular,
    lineHeight: 17,
    paddingHorizontal: 14,
    paddingVertical: 10,
  },
});
