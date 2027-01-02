import React from "react";
import { ActivityIndicator, StyleSheet, View } from "react-native";
import { router, type Href } from "expo-router";
import { Buildings, Plus } from "phosphor-react-native";
import { useAuth } from "@core/providers/AuthContext";
import { FormNotice } from "@shared/components/FormNotice";
import { PendingInvitations } from "@features/auth/components/PendingInvitations";
import {
  organizationRoleLabel,
  type OrganizationSummary,
} from "@features/auth/organizationSerializer";
import { useInvitationActions, useMyInvitations } from "@features/auth/useMyInvitations";
import {
  useCanCreateOrganization,
  useMyOrganizations,
  useSelectOrganization,
} from "@features/auth/useMyOrganizations";
import { Avatar } from "@shared/components/Avatar";
import { EmptyState } from "@shared/components/EmptyState";
import { ListGroup } from "@shared/components/ListGroup";
import { ListRow } from "@shared/components/ListRow";
import { StatusPill } from "@shared/components/StatusPill";
import { useTheme } from "@shared/hooks/useTheme";
import { GUTTER } from "@theme/tokens";

const AVATAR_SIZE = 40;

/** The organizations of the person, open invitations above them, and the way to create one. */
export function OrganizationList({
  onOpenCurrent,
}: {
  /** The session already holds a token for the current one. Without this it is selected again. */
  onOpenCurrent?: () => void;
}) {
  const { organizationId } = useAuth();
  const organizations = useMyOrganizations().data ?? [];
  const invitations = useMyInvitations().data ?? [];
  const canCreate = useCanCreateOrganization();
  const { select, selectingOrganizationId, error: selectError } = useSelectOrganization();
  const invitationActions = useInvitationActions();
  // Each hook clears only its own error, so both show until their next attempt.
  const error = [selectError, invitationActions.error].filter(Boolean).join("\n");

  const createRow = canCreate ? (
    <ListRow
      icon={Plus}
      iconSlot={AVATAR_SIZE}
      title="New organization"
      chevron
      onPress={() => router.push("/create-organization" as Href)}
    />
  ) : null;

  return (
    <>
      {error ? (
        <View style={styles.notice}>
          <FormNotice>{error}</FormNotice>
        </View>
      ) : null}
      <PendingInvitations
        invitations={invitations}
        pending={invitationActions.pending}
        onAccept={(invitation) => void invitationActions.accept(invitation)}
        onDecline={(invitation) => void invitationActions.decline(invitation)}
      />
      {organizations.length > 0 ? (
        <ListGroup title="Your organizations">
          {organizations.map((organization) => (
            <OrganizationRow
              key={organization.id}
              organization={organization}
              current={organization.id === organizationId}
              selecting={organization.id === selectingOrganizationId}
              busy={selectingOrganizationId !== null}
              onPress={() =>
                onOpenCurrent && organization.id === organizationId
                  ? onOpenCurrent()
                  : void select(organization)
              }
            />
          ))}
          {createRow}
        </ListGroup>
      ) : (
        <>
          <EmptyState
            icon={Buildings}
            title="No organization yet"
            text={
              canCreate
                ? "Create one, or ask an admin to invite you."
                : invitations.length > 0
                  ? "Accept an invitation to get started."
                  : "Ask an admin to invite you."
            }
          />
          {createRow ? <ListGroup>{createRow}</ListGroup> : null}
        </>
      )}
    </>
  );
}

function OrganizationRow({
  organization,
  current,
  selecting,
  busy,
  onPress,
}: {
  organization: OrganizationSummary;
  current: boolean;
  selecting: boolean;
  busy: boolean;
  onPress: () => void;
}) {
  const T = useTheme();
  const { name, role, suspended } = organization;
  return (
    <ListRow
      leading={<Avatar name={name} size={AVATAR_SIZE} shape="org" />}
      title={name}
      subtitle={organizationRoleLabel(role)}
      selected={current && !selecting}
      disabled={suspended || (busy && !selecting)}
      accessibilityLabel={suspended ? `${name}, suspended` : undefined}
      trailing={
        selecting ? (
          <ActivityIndicator size="small" color={T.accentText} />
        ) : suspended ? (
          <StatusPill label="Suspended" />
        ) : undefined
      }
      onPress={selecting ? undefined : onPress}
    />
  );
}

const styles = StyleSheet.create({
  notice: { marginHorizontal: GUTTER },
});
