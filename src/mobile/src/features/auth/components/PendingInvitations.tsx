import React from "react";
import { StyleSheet, View } from "react-native";
import {
  invitationRowState,
  invitationSubtitle,
  type InvitationRowState,
  type PendingInvitationAction,
} from "@features/auth/invitationRows";
import type { InvitationSummary } from "@features/auth/organizationSerializer";
import { Avatar } from "@shared/components/Avatar";
import { Button } from "@shared/components/Button";
import { ListGroup } from "@shared/components/ListGroup";
import { ListRow } from "@shared/components/ListRow";
import { SPACE } from "@theme/tokens";

type PendingInvitationsProps = {
  invitations: InvitationSummary[];
  pending: PendingInvitationAction | null;
  onAccept: (invitation: InvitationSummary) => void;
  onDecline: (invitation: InvitationSummary) => void;
};

export function PendingInvitations({
  invitations,
  pending,
  onAccept,
  onDecline,
}: PendingInvitationsProps) {
  if (invitations.length === 0) return null;

  return (
    <ListGroup title="Invitations">
      {invitations.map((invitation) => (
        <InvitationRow
          key={invitation.id}
          invitation={invitation}
          state={invitationRowState(pending, invitation.id)}
          onAccept={() => onAccept(invitation)}
          onDecline={() => onDecline(invitation)}
        />
      ))}
    </ListGroup>
  );
}

function InvitationRow({
  invitation,
  state,
  onAccept,
  onDecline,
}: {
  invitation: InvitationSummary;
  state: InvitationRowState;
  onAccept: () => void;
  onDecline: () => void;
}) {
  const { accepting, declining, disabled } = state;
  const name = invitation.organizationName;
  return (
    <ListRow
      leading={<Avatar name={name} size={40} shape="org" />}
      title={name}
      titleLines={2}
      subtitle={invitationSubtitle(invitation)}
      subtitleLines={2}
    >
      <View style={styles.actions}>
        <Button
          label="Accept"
          size="small"
          busy={accepting}
          disabled={disabled && !accepting}
          onPress={onAccept}
          accessibilityLabel={`Accept the invitation to ${name}`}
        />
        <Button
          label="Decline"
          size="small"
          kind="secondary"
          busy={declining}
          disabled={disabled && !declining}
          onPress={onDecline}
          accessibilityLabel={`Decline the invitation to ${name}`}
        />
      </View>
    </ListRow>
  );
}

const styles = StyleSheet.create({
  actions: { flexDirection: "row", gap: SPACE.sm, paddingTop: SPACE.sm },
});
