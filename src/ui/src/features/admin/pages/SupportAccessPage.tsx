import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { Link } from "react-router-dom";
import { Lifebuoy, ShieldCheck } from "@phosphor-icons/react";
import { useDocumentTitle } from "@/shared/hooks/useDocumentTitle";
import { useAppSelector } from "@/app/hooks";
import { StatusPill } from "@/components/ui/status-pill";
import { OptionTile } from "@/components/ui/option-tile";
import { Notice } from "@/components/ui/notice";
import { SettingGroupSkeleton, SettingGroup, SettingRow } from "@/components/ui/settings";
import { PageHeader, PageContainer } from "@/components/ui/page";
import { Button } from "@/components/ui/button";
import { friendlyErrorMessage } from "@/config";
import { supportConsentApi } from "@/features/admin/api/supportConsentApi";
import {
  SupportConsentMode,
  type SupportConsentModeView,
} from "@uniffy/proto/support/v1/support_consent_pb";

const POLICIES = [
  {
    mode: SupportConsentMode.OWNER_APPROVED,
    icon: <ShieldCheck size={18} weight="duotone" />,
    label: "Owner approval required",
    description: "Operators cannot enter until an organization admin approves the request.",
  },
  {
    mode: SupportConsentMode.OPERATOR_JUSTIFIED,
    icon: <Lifebuoy size={18} weight="duotone" />,
    label: "Operator states a reason",
    description: "Sessions start at once. You get a banner and an email, and can end the session.",
  },
];

export function SupportAccessPage() {
  useDocumentTitle("Support access");
  const organizationId = useAppSelector((s) => s.auth.currentOrganizationId);
  const [view, setView] = useState<SupportConsentModeView | null>(null);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);

  const refresh = useCallback(async () => {
    if (!organizationId) return;
    setLoading(true);
    try {
      const response = await supportConsentApi.getOrgConsentMode({
        organizationId,
      });
      setView(response.view ?? null);
    } catch (error) {
      const message = friendlyErrorMessage((error as Error).message);
      if (message) toast.error(message);
    } finally {
      setLoading(false);
    }
  }, [organizationId]);

  useEffect(() => {
    // eslint-disable-next-line react/react-compiler -- fetch on mount; refresh raises the loading flag before awaiting the API
    refresh();
  }, [refresh]);

  const handleSet = async (mode: SupportConsentMode) => {
    if (!organizationId) return;
    setSubmitting(true);
    try {
      const response = await supportConsentApi.setOrgConsentMode({
        organizationId,
        mode,
      });
      setView(response.view ?? null);
      toast.success("Support access policy updated");
    } catch (error) {
      const message = friendlyErrorMessage((error as Error).message);
      if (message) toast.error(message);
    } finally {
      setSubmitting(false);
    }
  };

  if (!view) {
    return (
      <PageContainer>
        <PageHeader title="Support access" />
        {loading ? (
          <SettingGroupSkeleton rows={2} />
        ) : (
          <Notice
            tone="danger"
            action={
              <Button variant="outline" size="sm" onClick={() => void refresh()}>
                Retry
              </Button>
            }
          >
            The support access policy could not be loaded.
          </Notice>
        )}
      </PageContainer>
    );
  }

  return (
    <PageContainer>
      <PageHeader title="Support access" />

      {view.lockedByDeployment ? (
        <SettingGroup>
          <SettingRow
            title={POLICIES[0].label}
            description={POLICIES[0].description}
            badge={<StatusPill tone="default">Set by the server</StatusPill>}
          />
        </SettingGroup>
      ) : (
        <div
          className="grid gap-3 md:grid-cols-2"
          role="radiogroup"
          aria-label="Support access policy"
        >
          {POLICIES.map(({ mode, icon, label, description }) => (
            <OptionTile
              key={mode}
              icon={icon}
              label={label}
              description={description}
              badge={
                view.deploymentMode === mode && (
                  <StatusPill tone="default">Server default</StatusPill>
                )
              }
              selected={view.effective === mode}
              disabled={submitting}
              onSelect={() => void handleSet(mode)}
            />
          ))}
        </div>
      )}

      {view.orgOverride !== SupportConsentMode.UNSPECIFIED && (
        <Button
          variant="outline"
          size="md"
          disabled={submitting}
          onClick={() => void handleSet(SupportConsentMode.UNSPECIFIED)}
        >
          Use server default
        </Button>
      )}

      <Notice tone="neutral">
        Every operator action lands in your{" "}
        <Link to="/admin/audit-logs" className="text-primary hover:underline">
          audit log
        </Link>
        . The owner is told when a session starts and can end it at any time.
      </Notice>
    </PageContainer>
  );
}
