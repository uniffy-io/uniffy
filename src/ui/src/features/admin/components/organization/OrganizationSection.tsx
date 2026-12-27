import { useCallback, useEffect, useState } from "react";
import { useAppDispatch, useAppSelector } from "@/app/hooks";
import { Notice } from "@/components/ui/notice";
import { SettingGroup, SettingRow } from "@/components/ui/settings";
import { PageHeader, PageContainer, PageSection } from "@/components/ui/page";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { friendlyErrorMessage } from "@/config";
import { DeleteOrganizationDialog } from "@/features/admin/components/organization/DeleteOrganizationDialog";
import { LeaveOrganizationCard } from "@/features/auth/components/LeaveOrganizationCard";
import { OrganizationGeneralForm } from "@/features/admin/components/organization/OrganizationGeneralForm";
import { OwnershipTransferDialog } from "@/features/admin/components/organization/OwnershipTransferDialog";
import {
  loadOrganization,
  type LoadedOrganization,
} from "@/features/admin/store/organizationThunks";
import { useDocumentTitle } from "@/shared/hooks/useDocumentTitle";

export function OrganizationSection() {
  useDocumentTitle("Organization");
  const dispatch = useAppDispatch();
  const organizationId = useAppSelector((state) => state.auth.currentOrganizationId);
  const role = useAppSelector((state) => state.auth.currentOrganizationRole);

  const [organization, setOrganization] = useState<LoadedOrganization | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [dialog, setDialog] = useState<"transfer" | "delete" | null>(null);

  const reload = useCallback(async () => {
    if (!organizationId) return;
    setLoading(true);
    setError(null);
    try {
      const loaded = await dispatch(loadOrganization(organizationId));
      setOrganization(loaded);
      if (!loaded) setError("Could not load this organization.");
    } catch (err) {
      setError(
        friendlyErrorMessage(err instanceof Error ? err.message : String(err)) ??
          "Could not load this organization.",
      );
    } finally {
      setLoading(false);
    }
  }, [dispatch, organizationId]);

  useEffect(() => {
    // eslint-disable-next-line react/react-compiler -- fetch on mount; reload raises the loading flag before awaiting the API
    void reload();
  }, [reload]);

  return (
    <PageContainer>
      <PageHeader title="Organization" />

      {!organization ? (
        loading || !error ? (
          <Card tone="surface" className="space-y-4 p-4 md:p-5">
            <Skeleton className="h-4 w-40" />
            <div className="grid grid-cols-1 gap-5 sm:grid-cols-2">
              <Skeleton variant="rectangular" className="h-10 w-full" />
              <Skeleton variant="rectangular" className="h-10 w-full" />
            </div>
          </Card>
        ) : (
          <Notice
            tone="danger"
            action={
              <Button variant="outline" size="sm" onClick={() => void reload()}>
                Retry
              </Button>
            }
          >
            {error}
          </Notice>
        )
      ) : (
        <>
          <OrganizationGeneralForm
            key={organization.id}
            organizationId={organization.id}
            saved={organization}
            onSaved={(fields) => setOrganization({ ...organization, ...fields })}
          />

          {role && (
            <PageSection title="Danger zone">
              {role === "OWNER" ? (
                <SettingGroup>
                  <SettingRow
                    stackOnMobile
                    title="Transfer ownership"
                    description="Hand this organization to another member. You stay as an admin."
                  >
                    <Button variant="outline" size="md" onClick={() => setDialog("transfer")}>
                      Transfer ownership
                    </Button>
                  </SettingRow>
                  <SettingRow
                    stackOnMobile
                    title="Delete organization"
                    description="Everyone loses access. A platform operator can restore it during the purge window."
                  >
                    <Button variant="destructive" size="md" onClick={() => setDialog("delete")}>
                      Delete organization
                    </Button>
                  </SettingRow>
                </SettingGroup>
              ) : (
                <LeaveOrganizationCard
                  organizationId={organization.id}
                  organizationName={organization.name}
                />
              )}
            </PageSection>
          )}

          {dialog === "transfer" && (
            <OwnershipTransferDialog
              organizationId={organization.id}
              organizationName={organization.name}
              onClose={() => setDialog(null)}
              onTransferred={() => {
                setDialog(null);
                void reload();
              }}
            />
          )}
          {dialog === "delete" && (
            <DeleteOrganizationDialog
              organizationId={organization.id}
              organization={organization}
              onClose={() => setDialog(null)}
            />
          )}
        </>
      )}
    </PageContainer>
  );
}
