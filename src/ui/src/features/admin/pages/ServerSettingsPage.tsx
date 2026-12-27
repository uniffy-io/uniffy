import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { useDocumentTitle } from "@/shared/hooks/useDocumentTitle";
import { StatusPill } from "@/components/ui/status-pill";
import { SettingGroup, SettingRow } from "@/components/ui/settings";
import { PageHeader, PageContainer } from "@/components/ui/page";
import { Select } from "@/components/ui/select";
import { ToggleSwitch } from "@/components/ui/toggle-switch";
import { friendlyErrorMessage } from "@/config";
import {
  accountDeletionGraceOptions,
  graceChoice,
  type GraceChoice,
  type GraceSetting,
} from "@/features/platform/api/accountDeletionGrace";
import { ORG_CREATION_POLICY_OPTIONS } from "@/features/platform/api/orgCreationPolicies";
import { systemConfigApi } from "@/features/platform/api/systemConfigApi";
import { OrgCreationPolicy } from "@uniffy/proto/superadmin/v1/system_config_pb";

const sourceBadge = (label: string | undefined) =>
  label && <StatusPill tone="default">{label}</StatusPill>;

export function ServerSettingsPage() {
  useDocumentTitle("Server settings");

  const [publicRegistration, setPublicRegistrationState] = useState(false);
  const [publicRegistrationSource, setPublicRegistrationSource] = useState<string>("default");
  const [systemConfigLoading, setSystemConfigLoading] = useState(true);
  // A failed load leaves the controls showing placeholders, and saving one would overwrite a
  // value the operator never saw.
  const [systemConfigFailed, setSystemConfigFailed] = useState(false);
  const [publicRegistrationSaving, setPublicRegistrationSaving] = useState(false);

  const [orgCreationPolicy, setOrgCreationPolicyState] = useState<OrgCreationPolicy>(
    OrgCreationPolicy.UNSPECIFIED,
  );
  const [orgCreationSource, setOrgCreationSource] = useState<string>("default");
  const [orgCreationSaving, setOrgCreationSaving] = useState(false);

  const [deletionGrace, setDeletionGrace] = useState<GraceSetting | undefined>(undefined);
  const [deletionGraceSaving, setDeletionGraceSaving] = useState(false);

  const [mfaRequiredForAdmins, setMfaRequiredForAdmins] = useState(false);
  const [mfaPolicyLoading, setMfaPolicyLoading] = useState(true);
  const [mfaPolicySaving, setMfaPolicySaving] = useState(false);

  const systemConfigUnavailable = systemConfigLoading || systemConfigFailed;
  const systemConfigBadge = (loaded: string) =>
    systemConfigLoading ? "Loading" : systemConfigFailed ? "Unavailable" : loaded;

  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      setSystemConfigLoading(true);
      setMfaPolicyLoading(true);
      setSystemConfigFailed(false);
      try {
        const [systemResponse, mfaResponse] = await Promise.all([
          systemConfigApi.getSystemConfig({}),
          systemConfigApi.getMfaPolicy({}),
        ]);
        const flag = systemResponse.config?.publicRegistration;
        if (!cancelled && flag) {
          setPublicRegistrationState(flag.enabled);
          setPublicRegistrationSource(flag.source || "default");
        }
        const orgCreation = systemResponse.config?.orgCreation;
        if (!cancelled && orgCreation) {
          setOrgCreationPolicyState(orgCreation.policy);
          setOrgCreationSource(orgCreation.source || "default");
        }
        const loadedGrace = systemResponse.config?.accountDeletionGrace;
        if (!cancelled && loadedGrace) {
          setDeletionGrace({
            days: loadedGrace.days,
            source: loadedGrace.source || "default",
            serverDefaultDays: loadedGrace.serverDefaultDays,
          });
        }
        const policy = mfaResponse.policy;
        if (!cancelled && policy) {
          setMfaRequiredForAdmins(policy.requiredForSystemAdmins);
        }
      } catch (err) {
        if (!cancelled) setSystemConfigFailed(true);
        const friendly = friendlyErrorMessage((err as Error).message);
        if (friendly) toast.error(friendly);
      } finally {
        if (!cancelled) {
          setSystemConfigLoading(false);
          setMfaPolicyLoading(false);
        }
      }
    };
    void load();
    return () => {
      cancelled = true;
    };
  }, []);

  const updateMfaPolicy = useCallback(async (requiredForSystemAdmins: boolean) => {
    setMfaPolicySaving(true);
    try {
      const response = await systemConfigApi.setMfaPolicy({
        requiredForSystemAdmins,
      });
      const policy = response.policy;
      if (policy) {
        setMfaRequiredForAdmins(policy.requiredForSystemAdmins);
      }
      toast.success(
        requiredForSystemAdmins
          ? "MFA now required for platform admins"
          : "MFA no longer required for platform admins",
      );
    } catch (err) {
      const friendly = friendlyErrorMessage((err as Error).message);
      if (friendly) toast.error(friendly);
    } finally {
      setMfaPolicySaving(false);
    }
  }, []);

  const handlePublicRegistrationChange = useCallback(
    async (enabled: boolean) => {
      const previous = publicRegistration;
      setPublicRegistrationState(enabled);
      setPublicRegistrationSaving(true);
      try {
        const response = await systemConfigApi.setPublicRegistration({ enabled });
        const flag = response.config?.publicRegistration;
        if (flag) {
          setPublicRegistrationState(flag.enabled);
          setPublicRegistrationSource(flag.source || "default");
        }
        toast.success(`Public registration ${enabled ? "enabled" : "disabled"}`);
      } catch (err) {
        setPublicRegistrationState(previous);
        const friendly = friendlyErrorMessage((err as Error).message);
        if (friendly) toast.error(friendly);
      } finally {
        setPublicRegistrationSaving(false);
      }
    },
    [publicRegistration],
  );

  const handleOrgCreationPolicyChange = useCallback(
    async (policy: OrgCreationPolicy) => {
      const previous = orgCreationPolicy;
      if (policy === previous) return;
      setOrgCreationPolicyState(policy);
      setOrgCreationSaving(true);
      try {
        const response = await systemConfigApi.setOrgCreationPolicy(policy);
        const orgCreation = response.config?.orgCreation;
        if (orgCreation) {
          setOrgCreationPolicyState(orgCreation.policy);
          setOrgCreationSource(orgCreation.source || "default");
        }
        toast.success("Organization creation updated");
      } catch (err) {
        setOrgCreationPolicyState(previous);
        const friendly = friendlyErrorMessage((err as Error).message);
        if (friendly) toast.error(friendly);
      } finally {
        setOrgCreationSaving(false);
      }
    },
    [orgCreationPolicy],
  );

  const handleDeletionGraceChange = useCallback(
    async (choice: GraceChoice) => {
      if (choice === graceChoice(deletionGrace)) return;
      setDeletionGraceSaving(true);
      try {
        const response = await systemConfigApi.setAccountDeletionGrace(choice);
        const saved = response.config?.accountDeletionGrace;
        if (saved) {
          setDeletionGrace({
            days: saved.days,
            source: saved.source || "default",
            serverDefaultDays: saved.serverDefaultDays,
          });
        }
        toast.success("Account deletion grace period updated");
      } catch (err) {
        const friendly = friendlyErrorMessage((err as Error).message);
        if (friendly) toast.error(friendly);
      } finally {
        setDeletionGraceSaving(false);
      }
    },
    [deletionGrace],
  );

  return (
    <PageContainer>
      <PageHeader title="Server settings" />

      <SettingGroup>
        <SettingRow
          title="Public registration"
          badge={sourceBadge(systemConfigBadge(publicRegistrationSource))}
        >
          <ToggleSwitch
            ariaLabel="Public registration"
            enabled={publicRegistration}
            onChange={(value) => void handlePublicRegistrationChange(value)}
            disabled={systemConfigUnavailable || publicRegistrationSaving}
          />
        </SettingRow>
        <SettingRow
          title="Organization creation"
          badge={sourceBadge(systemConfigBadge(orgCreationSource))}
          stackOnMobile
        >
          <Select
            value={
              orgCreationPolicy === OrgCreationPolicy.UNSPECIFIED ? undefined : orgCreationPolicy
            }
            onChange={(value) => void handleOrgCreationPolicyChange(value)}
            options={ORG_CREATION_POLICY_OPTIONS}
            placeholder={systemConfigLoading ? "Loading..." : "Choose who may create"}
            disabled={systemConfigUnavailable || orgCreationSaving}
            className="w-full shrink-0 sm:w-auto"
            triggerClassName="w-full sm:w-64"
            menuMinWidth={256}
            ariaLabel="Organization creation"
          />
        </SettingRow>
        <SettingRow
          title="Account deletion grace period"
          description="Deletions already scheduled keep their date."
          badge={sourceBadge(systemConfigBadge(deletionGrace?.source ?? "default"))}
          stackOnMobile
        >
          <Select
            value={graceChoice(deletionGrace)}
            onChange={(value) => void handleDeletionGraceChange(value)}
            options={accountDeletionGraceOptions(deletionGrace)}
            placeholder={systemConfigLoading ? "Loading..." : "Choose a period"}
            disabled={systemConfigUnavailable || !deletionGrace || deletionGraceSaving}
            className="w-full shrink-0 sm:w-auto"
            triggerClassName="w-full sm:w-64"
            menuMinWidth={256}
            ariaLabel="Account deletion grace period"
          />
        </SettingRow>
        <SettingRow
          title="Require two factor authentication for platform admins"
          description="Takes effect on the next sign in."
          badge={sourceBadge(
            mfaPolicyLoading ? "Loading" : systemConfigFailed ? "Unavailable" : undefined,
          )}
        >
          <ToggleSwitch
            ariaLabel="Require two factor authentication for platform admins"
            enabled={mfaRequiredForAdmins}
            onChange={(value) => void updateMfaPolicy(value)}
            disabled={mfaPolicyLoading || systemConfigFailed || mfaPolicySaving}
          />
        </SettingRow>
      </SettingGroup>
    </PageContainer>
  );
}
