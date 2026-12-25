import React, { useEffect, useState } from "react";
import { View, Text, TouchableOpacity, StyleSheet, ActivityIndicator } from "react-native";
import { WarningCircle } from "phosphor-react-native";
import { useAuth } from "@core/providers/AuthContext";
import { useMyOrganizations, useSelectOrganization } from "@features/auth/useMyOrganizations";
import { OwnerPickerSheet } from "@features/you/components/OwnerPickerSheet";
import { describeTransferRefusal, type DeletionBlocker } from "@features/you/accountDeletionForm";
import { resumeAccountDeletionIn } from "@features/you/accountDeletionResume";
import { directoryNotice } from "@features/you/accountDeletionReview";
import type { DeletionOrganization, OwnerCandidate } from "@features/you/accountDeletionSerializer";
import { useTransferOwnership } from "@features/you/useAccountDeletion";
import { AnnouncedText } from "@shared/components/AnnouncedText";
import { useTheme } from "@shared/hooks/useTheme";
import { FONT } from "@theme/typography";

function otherMembers(count: number): string {
  return count === 1 ? "1 other person works" : `${count} other people work`;
}

/**
 * What stands between the person and deleting their account, each with its way out. Ownership is
 * handed over here, never by deleting the organization other people work in.
 */
export function DeletionBlockers({ blockers }: { blockers: DeletionBlocker[] }) {
  const T = useTheme();
  const { organizationId } = useAuth();
  const { data: organizations } = useMyOrganizations();
  const { select, selectingOrganizationId, error: switchError } = useSelectOrganization();
  const transfer = useTransferOwnership();
  const [pickerOrganization, setPickerOrganization] = useState<DeletionOrganization | null>(null);
  const [pickerVisible, setPickerVisible] = useState(false);
  const [transferError, setTransferError] = useState<string | null>(null);

  // A switch that never happened must not reopen this screen on some later visit to that
  // organization.
  useEffect(() => () => resumeAccountDeletionIn(null), []);

  const openPicker = (organization: DeletionOrganization) => {
    setTransferError(null);
    setPickerOrganization(organization);
    setPickerVisible(true);
  };

  const switchTo = (organization: DeletionOrganization) => {
    resumeAccountDeletionIn(organization.id);
    void select(organization);
  };

  const handleTransfer = (candidate: OwnerCandidate) => {
    if (!pickerOrganization) return;
    setTransferError(null);
    transfer.mutate(
      { organizationId: pickerOrganization.id, newOwnerUserId: candidate.userId },
      {
        onSuccess: () => setPickerVisible(false),
        onError: (err) => setTransferError(describeTransferRefusal(err)),
      },
    );
  };

  const renderTransfer = (organization: DeletionOrganization) => {
    const current = organization.id === organizationId;
    const suspended = organizations?.find((org) => org.id === organization.id)?.suspended ?? false;
    const switching = selectingOrganizationId === organization.id;
    return (
      <View
        key={organization.id}
        style={[styles.card, { backgroundColor: T.surface, borderColor: T.orange + "66" }]}
      >
        <View style={styles.titleRow}>
          <WarningCircle size={18} color={T.orange} weight="fill" />
          <Text style={[styles.title, { color: T.textBright }]}>
            {organization.name} needs a new owner
          </Text>
        </View>
        <Text style={[styles.body, { color: T.text }]}>
          You own this organization and {otherMembers(organization.otherActiveMemberCount)} in it.
          Choose who takes over before you delete your account.
        </Text>
        {current ? (
          <TouchableOpacity
            style={[styles.action, { backgroundColor: T.accent }]}
            onPress={() => openPicker(organization)}
            activeOpacity={0.8}
            accessibilityRole="button"
          >
            <Text style={styles.actionText}>Choose new owner</Text>
          </TouchableOpacity>
        ) : suspended ? (
          <Text style={[styles.hint, { color: T.textDim }]}>
            This organization is suspended, so it cannot be opened to choose a new owner. Write to
            the people who run this Uniffy server. They can choose one for you or lift the
            suspension.
          </Text>
        ) : (
          <>
            <TouchableOpacity
              style={[styles.action, { backgroundColor: T.accent }]}
              onPress={() => switchTo(organization)}
              disabled={selectingOrganizationId !== null}
              activeOpacity={0.8}
              accessibilityRole="button"
              accessibilityState={{ busy: switching }}
            >
              {switching ? (
                <ActivityIndicator size="small" color="#fff" />
              ) : (
                <Text style={styles.actionText} numberOfLines={1}>
                  Switch to {organization.name}
                </Text>
              )}
            </TouchableOpacity>
            <Text style={[styles.hint, { color: T.textDim }]}>
              A new owner is chosen from inside the organization. You come back to this screen after
              the switch.
            </Text>
          </>
        )}
      </View>
    );
  };

  const renderNotice = (key: string, title: string, body: string) => (
    <View
      key={key}
      style={[styles.card, { backgroundColor: T.surface, borderColor: T.orange + "66" }]}
    >
      <View style={styles.titleRow}>
        <WarningCircle size={18} color={T.orange} weight="fill" />
        <Text style={[styles.title, { color: T.textBright }]}>{title}</Text>
      </View>
      <Text style={[styles.body, { color: T.text }]}>{body}</Text>
    </View>
  );

  return (
    <>
      {blockers.length > 0 ? (
        <View style={styles.section}>
          <Text style={[styles.sectionLabel, { color: T.textDim }]}>BEFORE YOU CAN DELETE</Text>
          {switchError ? (
            <AnnouncedText style={[styles.switchError, { color: T.red }]}>
              {switchError}
            </AnnouncedText>
          ) : null}
          {blockers.map((blocker) => {
            switch (blocker.kind) {
              case "transfer_required":
                return renderTransfer(blocker.organization);
              case "directory_managed":
                return renderNotice(
                  `${blocker.kind}:${blocker.organization.id}`,
                  `${blocker.organization.name} manages your account`,
                  directoryNotice(blocker.organization),
                );
              case "unrecognized":
                return renderNotice(
                  `${blocker.kind}:${blocker.organization.id}`,
                  "Update the app to continue",
                  `This version of the app cannot tell what deleting your account does to ${blocker.organization.name}. Update the app, then try again.`,
                );
              case "last_system_admin":
                return renderNotice(
                  blocker.kind,
                  "You are the only platform operator",
                  "Make another account a platform operator first. Without one, nobody could manage this server.",
                );
              case "password_required":
                return renderNotice(
                  blocker.kind,
                  "Set a password first",
                  "Deleting your account asks for your password, and this account has none. Sign out, then use Forgot password on the sign-in screen to set one.",
                );
            }
          })}
        </View>
      ) : null}

      <OwnerPickerSheet
        visible={pickerVisible}
        organization={pickerOrganization}
        busy={transfer.isPending}
        error={transferError}
        onTransfer={handleTransfer}
        onClose={() => setPickerVisible(false)}
      />
    </>
  );
}

const styles = StyleSheet.create({
  section: { gap: 10 },
  sectionLabel: { fontSize: 11, fontFamily: FONT.semibold, letterSpacing: 0.8 },
  card: { borderRadius: 12, borderWidth: 1, padding: 14, gap: 10 },
  titleRow: { flexDirection: "row", alignItems: "center", gap: 8 },
  title: { flex: 1, fontSize: 15, fontFamily: FONT.semibold },
  body: { fontSize: 13, fontFamily: FONT.regular, lineHeight: 19 },
  hint: { fontSize: 12, fontFamily: FONT.regular, lineHeight: 17 },
  action: {
    height: 44,
    borderRadius: 10,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 14,
  },
  actionText: { fontSize: 14, fontFamily: FONT.semibold, color: "#fff" },
  switchError: { fontSize: 13, fontFamily: FONT.medium },
});
