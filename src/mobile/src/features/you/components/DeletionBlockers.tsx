import React, { useEffect, useState } from "react";
import { StyleSheet, View } from "react-native";
import { WarningCircle } from "phosphor-react-native";
import { useAuth } from "@core/providers/AuthContext";
import { FormNotice } from "@shared/components/FormNotice";
import { useMyOrganizations, useSelectOrganization } from "@features/auth/useMyOrganizations";
import { OwnerPickerSheet } from "@features/you/components/OwnerPickerSheet";
import { describeTransferRefusal, type DeletionBlocker } from "@features/you/accountDeletionForm";
import { resumeAccountDeletionIn } from "@features/you/accountDeletionResume";
import { directoryNotice } from "@features/you/accountDeletionReview";
import type { DeletionOrganization, OwnerCandidate } from "@features/you/accountDeletionSerializer";
import { useTransferOwnership } from "@features/you/useAccountDeletion";
import { AppText } from "@shared/components/AppText";
import { Button } from "@shared/components/Button";
import { ListGroup } from "@shared/components/ListGroup";
import { SectionHeader } from "@shared/components/SectionHeader";
import { useTheme } from "@shared/hooks/useTheme";
import { GUTTER, SPACE } from "@theme/tokens";

function otherMembers(count: number): string {
  return count === 1 ? "1 other person works" : `${count} other people work`;
}

/**
 * What stands between the person and deleting their account, each with its way out. Ownership is
 * handed over here, never by deleting the organization other people work in.
 */
export function DeletionBlockers({ blockers }: { blockers: DeletionBlocker[] }) {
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
    return (
      <Blocker
        key={organization.id}
        title={`${organization.name} needs a new owner`}
        text={`You own this organization and ${otherMembers(organization.otherActiveMemberCount)} in it. Choose who takes over before you delete your account.`}
        hint={
          current
            ? undefined
            : suspended
              ? "This organization is suspended, so it cannot be opened to choose a new owner. Write to the people who run this Uniffy server. They can choose one for you or lift the suspension."
              : "A new owner is chosen from inside the organization. You come back to this screen after the switch."
        }
      >
        {current ? (
          <Button full label="Choose new owner" onPress={() => openPicker(organization)} />
        ) : suspended ? null : (
          <Button
            full
            label={`Switch to ${organization.name}`}
            onPress={() => switchTo(organization)}
            disabled={
              selectingOrganizationId !== null && selectingOrganizationId !== organization.id
            }
            busy={selectingOrganizationId === organization.id}
          />
        )}
      </Blocker>
    );
  };

  const renderBlocker = (blocker: DeletionBlocker) => {
    switch (blocker.kind) {
      case "transfer_required":
        return renderTransfer(blocker.organization);
      case "directory_managed":
        return (
          <Blocker
            key={`${blocker.kind}:${blocker.organization.id}`}
            title={`${blocker.organization.name} manages your account`}
            text={directoryNotice(blocker.organization)}
          />
        );
      case "unrecognized":
        return (
          <Blocker
            key={`${blocker.kind}:${blocker.organization.id}`}
            title="Update the app to continue"
            text={`This version of the app cannot tell what deleting your account does to ${blocker.organization.name}. Update the app, then try again.`}
          />
        );
      case "last_system_admin":
        return (
          <Blocker
            key={blocker.kind}
            title="You are the only platform operator"
            text="Make another account a platform operator first. Without one, nobody could manage this server."
          />
        );
      case "password_required":
        return (
          <Blocker
            key={blocker.kind}
            title="Set a password first"
            text="Deleting your account asks for your password, and this account has none. Sign out, then use Forgot password on the sign-in screen to set one."
          />
        );
    }
  };

  return (
    <>
      {blockers.length > 0 ? (
        <View>
          <SectionHeader title="Before you can delete" style={styles.header} />
          <View style={styles.blockers}>
            {switchError ? (
              <View style={styles.notice}>
                <FormNotice>{switchError}</FormNotice>
              </View>
            ) : null}
            {blockers.map(renderBlocker)}
          </View>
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

function Blocker({
  title,
  text,
  hint,
  children,
}: {
  title: string;
  text: string;
  hint?: string;
  children?: React.ReactNode;
}) {
  const T = useTheme();
  return (
    <ListGroup footer={hint}>
      <View style={styles.blocker}>
        <View style={styles.titleRow}>
          <WarningCircle size={22} color={T.yellow} />
          <AppText variant="headline" style={styles.title}>
            {title}
          </AppText>
        </View>
        <AppText variant="callout" tone="secondary">
          {text}
        </AppText>
        {children}
      </View>
    </ListGroup>
  );
}

const styles = StyleSheet.create({
  header: { marginHorizontal: GUTTER },
  blockers: { gap: SPACE.lg },
  notice: { marginHorizontal: GUTTER },
  blocker: { padding: SPACE.lg, gap: SPACE.md },
  titleRow: { flexDirection: "row", gap: SPACE.md },
  title: { flex: 1 },
});
