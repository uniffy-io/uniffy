import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { useDocumentTitle } from "@/shared/hooks/useDocumentTitle";
import { useTheme } from "@/config/theme/themeContext";
import { Button } from "@/components/ui/button";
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
import {
  Buildings,
  HardDrives,
  ShieldCheck,
  UsersThree,
  UserMinus,
  Bell,
  PaintBrush,
  Envelope,
  Key,
  Desktop,
  Sun,
  Moon,
} from "@phosphor-icons/react";
import { cn } from "@/shared/utils/cn";

interface SettingShellProps {
  icon: React.ComponentType<{ className?: string }>;
  title: string;
  description: string;
  badge?: string;
  control: React.ReactNode;
  /** Puts a wide control under the text on phones instead of squeezing it beside the text. */
  stackOnMobile?: boolean;
}

function SettingShell({
  icon: Icon,
  title,
  description,
  badge,
  control,
  stackOnMobile = false,
}: SettingShellProps) {
  return (
    <div className="group relative overflow-hidden rounded-xl bg-card shadow-edge transition-shadow duration-150 hover:shadow-edge-strong">
      <div className="absolute inset-0 bg-gradient-to-br from-primary/5 to-transparent opacity-0 group-hover:opacity-100 transition-opacity duration-300" />
      <div
        className={cn(
          "relative flex p-3 md:p-5",
          stackOnMobile
            ? "flex-col gap-3 sm:flex-row sm:items-center sm:justify-between"
            : "items-center justify-between",
        )}
      >
        <div className="flex items-start gap-4 flex-1">
          <div className="rounded-lg bg-primary/10 p-2.5 group-hover:bg-primary/20 transition-colors duration-300">
            <Icon className="h-5 w-5 text-primary" />
          </div>
          <div className="flex-1">
            <div className="flex items-center gap-2">
              <div className="font-semibold text-foreground">{title}</div>
              {badge && (
                <span className="px-2 py-0.5 text-xs font-medium rounded-full bg-primary/10 text-primary border border-primary/20">
                  {badge}
                </span>
              )}
            </div>
            <div className="text-sm text-muted-foreground mt-1">{description}</div>
          </div>
        </div>
        {control}
      </div>
    </div>
  );
}

interface SettingItemProps extends Omit<SettingShellProps, "control" | "stackOnMobile"> {
  enabled: boolean;
  onChange: (enabled: boolean) => void;
  disabled?: boolean;
}

function SettingItem({ enabled, onChange, disabled, ...shell }: SettingItemProps) {
  return (
    <SettingShell
      {...shell}
      control={<ToggleSwitch enabled={enabled} onChange={onChange} disabled={disabled} />}
    />
  );
}

export function ServerSettingsPage() {
  useDocumentTitle("Server Settings");
  const { themeMode, availableModes, setTheme } = useTheme();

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

  // Visual-only placeholder toggles; not persisted.
  const [maintenanceMode, setMaintenanceMode] = useState(false);
  const [emailNotifications, setEmailNotifications] = useState(true);
  const [auditLogging, setAuditLogging] = useState(true);
  const [apiRateLimiting, setApiRateLimiting] = useState(true);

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
    <div className="flex flex-col gap-6 max-w-3xl w-full mx-auto">
      <div className="flex items-start gap-3">
        <div className="p-2 rounded-lg bg-primary/10 shrink-0">
          <HardDrives size={22} weight="duotone" className="text-primary" />
        </div>
        <div className="flex-1 min-w-0">
          <h1 className="text-xl font-semibold text-foreground">Server settings</h1>
          <p className="text-sm text-muted-foreground mt-1">
            Configure global system behavior and preferences.
          </p>
        </div>
      </div>

      <div className="rounded-xl bg-surface shadow-edge overflow-hidden">
        <div className="border-b border-border bg-muted/30 px-4 md:px-6 py-3 md:py-4">
          <div className="flex items-center gap-3">
            <PaintBrush size={20} weight="duotone" className="text-primary" />
            <div>
              <h3 className="text-lg font-semibold text-foreground">Default Appearance</h3>
              <p className="text-sm text-muted-foreground">Set the default theme for new users</p>
            </div>
          </div>
        </div>
        <div className="p-4 md:p-6">
          <div className="flex gap-2 md:gap-3">
            {availableModes.map((mode) => {
              const Icon = mode === "dark" ? Moon : mode === "light" ? Sun : Desktop;
              return (
                <button
                  key={mode}
                  onClick={() => setTheme(mode)}
                  className={cn(
                    "flex-1 rounded-lg p-4 transition-shadow duration-150",
                    themeMode === mode
                      ? "bg-primary/5 shadow-edge-primary"
                      : "bg-card shadow-edge hover:shadow-edge-strong",
                  )}
                >
                  <div className="flex flex-col items-center gap-2">
                    <Icon size={24} weight="duotone" className="text-muted-foreground" />
                    <span className="text-sm font-medium capitalize">{mode}</span>
                    {themeMode === mode && (
                      <span className="text-xs text-primary font-medium">Active</span>
                    )}
                  </div>
                </button>
              );
            })}
          </div>
        </div>
      </div>

      <div className="rounded-xl bg-surface shadow-edge overflow-hidden">
        <div className="border-b border-border bg-muted/30 px-4 md:px-6 py-3 md:py-4">
          <div className="flex items-center gap-3">
            <ShieldCheck size={20} weight="duotone" className="text-primary" />
            <div>
              <h3 className="text-lg font-semibold text-foreground">Security & Access</h3>
              <p className="text-sm text-muted-foreground">
                Control authentication and user access settings
              </p>
            </div>
          </div>
        </div>
        <div className="p-4 md:p-6 space-y-3">
          <SettingItem
            icon={HardDrives}
            title="Maintenance Mode"
            description="Temporarily disable access for non-admin users during system updates"
            enabled={maintenanceMode}
            onChange={setMaintenanceMode}
            badge={maintenanceMode ? "Active" : undefined}
          />
          <SettingItem
            icon={UsersThree}
            title="Public Registration"
            description="Allow new users to create accounts without an invite"
            enabled={publicRegistration}
            onChange={(value) => void handlePublicRegistrationChange(value)}
            disabled={systemConfigUnavailable || publicRegistrationSaving}
            badge={systemConfigBadge(publicRegistrationSource)}
          />
          <SettingShell
            icon={Buildings}
            title="Organization creation"
            description="Who may create organizations from the app."
            badge={systemConfigBadge(orgCreationSource)}
            stackOnMobile
            control={
              <Select
                value={
                  orgCreationPolicy === OrgCreationPolicy.UNSPECIFIED
                    ? undefined
                    : orgCreationPolicy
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
            }
          />
          <SettingShell
            icon={UserMinus}
            title="Account deletion grace period"
            description="How long a deleted account stays restorable before it is erased. Deletions already scheduled keep their date. Server default follows the server's environment setting."
            badge={systemConfigBadge(deletionGrace?.source ?? "default")}
            stackOnMobile
            control={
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
            }
          />
          <SettingItem
            icon={Key}
            title="Require two factor authentication for platform admins"
            description="Every platform admin must enrol an authenticator app. Takes effect on the next sign in."
            enabled={mfaRequiredForAdmins}
            onChange={(value) => void updateMfaPolicy(value)}
            disabled={mfaPolicyLoading || systemConfigFailed || mfaPolicySaving}
            badge={mfaPolicyLoading ? "Loading" : systemConfigFailed ? "Unavailable" : undefined}
          />
        </div>
      </div>

      <div className="rounded-xl bg-surface shadow-edge overflow-hidden">
        <div className="border-b border-border bg-muted/30 px-4 md:px-6 py-3 md:py-4">
          <div className="flex items-center gap-3">
            <HardDrives size={20} weight="duotone" className="text-primary" />
            <div>
              <h3 className="text-lg font-semibold text-foreground">System & Monitoring</h3>
              <p className="text-sm text-muted-foreground">
                Configure system behavior and tracking features
              </p>
            </div>
          </div>
        </div>
        <div className="p-4 md:p-6 space-y-3">
          <SettingItem
            icon={ShieldCheck}
            title="Audit Logging"
            description="Track and record all system activities for security compliance"
            enabled={auditLogging}
            onChange={setAuditLogging}
            badge="Recommended"
          />
          <SettingItem
            icon={HardDrives}
            title="API Rate Limiting"
            description="Protect against abuse by limiting API requests per user"
            enabled={apiRateLimiting}
            onChange={setApiRateLimiting}
          />
        </div>
      </div>

      <div className="rounded-xl bg-surface shadow-edge overflow-hidden">
        <div className="border-b border-border bg-muted/30 px-4 md:px-6 py-3 md:py-4">
          <div className="flex items-center gap-3">
            <Bell size={20} weight="duotone" className="text-primary" />
            <div>
              <h3 className="text-lg font-semibold text-foreground">Notifications</h3>
              <p className="text-sm text-muted-foreground">
                Manage system-wide notification preferences
              </p>
            </div>
          </div>
        </div>
        <div className="p-4 md:p-6 space-y-3">
          <SettingItem
            icon={Envelope}
            title="Email Notifications"
            description="Send email alerts for important system events and updates"
            enabled={emailNotifications}
            onChange={setEmailNotifications}
          />
        </div>
      </div>

      <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 rounded-xl border border-dashed border-primary/30 bg-primary/5 p-4 md:p-5">
        <div>
          <div className="font-medium text-foreground">Need to reset settings?</div>
          <div className="text-sm text-muted-foreground">
            Restore all settings to their default values
          </div>
        </div>
        <Button variant="outline" size="sm" className="shrink-0">
          Reset to Defaults
        </Button>
      </div>
    </div>
  );
}
