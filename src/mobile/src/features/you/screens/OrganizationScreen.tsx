import React from "react";
import { OrganizationList } from "@features/auth/components/OrganizationList";
import { useMyInvitations } from "@features/auth/useMyInvitations";
import { useMyOrganizations } from "@features/auth/useMyOrganizations";
import { usePullRefresh } from "@shared/hooks/usePullRefresh";
import { ErrorState } from "@shared/components/ErrorState";
import { Screen } from "@shared/components/Screen";
import { ScreenHeader } from "@shared/components/ScreenHeader";
import { ScreenScroll } from "@shared/components/ScreenScroll";
import { readState } from "@shared/lib/failedRead";
import { openRoute } from "@shared/navigation/openRoute";

// A switch needs nothing here: AuthGate resets the whole stack once the organization changes, so no
// screen of the previous organization stays behind.
const openHome = () => openRoute("/");

export function OrganizationScreen() {
  const organizations = useMyOrganizations();
  const invitations = useMyInvitations();
  const load = () => Promise.all([organizations.refetch(), invitations.refetch()]);
  const refresh = usePullRefresh(load);

  return (
    <Screen background="grouped" header={<ScreenHeader title="Organization" />}>
      <ScreenScroll
        refresh={refresh}
        state={readState(organizations)}
        error={
          <ErrorState
            title="Organizations could not be loaded"
            onRetry={() => void load()}
            retrying={organizations.isFetching}
          />
        }
      >
        <OrganizationList onOpenCurrent={openHome} />
      </ScreenScroll>
    </Screen>
  );
}
