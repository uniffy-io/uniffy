import React from "react";
import { useAuth } from "@core/providers/AuthContext";
import { EntryScreen } from "@features/auth/components/EntryScreen";
import { OrganizationList } from "@features/auth/components/OrganizationList";
import { SessionGroup } from "@features/auth/components/SessionGroup";
import { useMyInvitations } from "@features/auth/useMyInvitations";
import { useMyOrganizations } from "@features/auth/useMyOrganizations";
import { useSignOut } from "@features/auth/useSignOut";
import { ErrorState } from "@shared/components/ErrorState";
import { LoadingState } from "@shared/components/LoadingState";

export function SelectOrgScreen() {
  const { user } = useAuth();
  const { signOut, signingOut } = useSignOut();
  const organizations = useMyOrganizations();
  const invitations = useMyInvitations();

  return (
    <EntryScreen
      title="Choose an organization"
      text={user ? `Signed in as ${user.email}` : undefined}
    >
      {organizations.data ? (
        <OrganizationList />
      ) : organizations.isError ? (
        <ErrorState
          title="Organizations could not be loaded"
          onRetry={() => {
            void organizations.refetch();
            void invitations.refetch();
          }}
          retrying={organizations.isFetching}
        />
      ) : (
        <LoadingState rows={3} />
      )}
      <SessionGroup onSignOut={() => void signOut()} signingOut={signingOut} />
    </EntryScreen>
  );
}
