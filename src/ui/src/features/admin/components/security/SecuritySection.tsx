import { useCallback, useEffect, useState } from "react";
import { SettingGroupSkeleton, SettingGroup, SettingRow } from "@/components/ui/settings";
import { Notice } from "@/components/ui/notice";
import { PageHeader, PageContainer } from "@/components/ui/page";
import { ToggleSwitch } from "@/components/ui/toggle-switch";
import { toast } from "sonner";
import { useAppSelector } from "@/app/hooks";
import { useDocumentTitle } from "@/shared/hooks/useDocumentTitle";
import { securityApi } from "@/features/admin/api/securityApi";
import { friendlyErrorMessage } from "@/config";
import type { SecuritySettings } from "@uniffy/proto/organizations/v1/organizations_pb";

export function SecuritySection() {
  useDocumentTitle("Authentication");
  const organizationId = useAppSelector((state) => state.auth.currentOrganizationId);
  const role = useAppSelector((state) => state.auth.currentOrganizationRole);
  const isAdmin = role === "OWNER" || role === "ADMIN";

  const [settings, setSettings] = useState<SecuritySettings | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [savingKey, setSavingKey] = useState<string | null>(null);

  const reload = useCallback(async () => {
    if (!organizationId) return;
    setLoading(true);
    setError(null);
    try {
      const response = await securityApi.get({ organizationId });
      setSettings(response.settings ?? null);
    } catch (err) {
      const friendly =
        friendlyErrorMessage(err instanceof Error ? err.message : String(err)) ??
        "Could not load security settings";
      setError(friendly);
    } finally {
      setLoading(false);
    }
  }, [organizationId]);

  useEffect(() => {
    // eslint-disable-next-line react/react-compiler -- fetch on mount; reload raises the loading flag before awaiting the API
    void reload();
  }, [reload]);

  const togglePasswordReset = (enabled: boolean) =>
    applyChange(
      "password_reset_enabled",
      { passwordResetEnabled: enabled },
      enabled
        ? "Password reset enabled for this organization"
        : "Password reset disabled for this organization",
    );

  const toggleMfaMembers = (enabled: boolean) =>
    applyChange(
      "mfa_required_for_members",
      { mfaRequiredForMembers: enabled },
      enabled ? "MFA now required for every member" : "MFA no longer required for members",
    );

  const toggleMfaAdmins = (enabled: boolean) =>
    applyChange(
      "mfa_required_for_admins",
      { mfaRequiredForAdmins: enabled },
      enabled
        ? "MFA now required for organization admins"
        : "MFA no longer required for organization admins",
    );

  const toggleAuthoredContentErasure = (allowed: boolean) =>
    applyChange(
      "authored_content_erasure_allowed",
      { authoredContentErasureAllowed: allowed },
      allowed
        ? "Members can delete their messages and comments with their account"
        : "Messages and comments stay when a member deletes their account",
    );

  const applyChange = async (
    key: string,
    patch: Partial<{
      passwordResetEnabled: boolean;
      mfaRequiredForMembers: boolean;
      mfaRequiredForAdmins: boolean;
      authoredContentErasureAllowed: boolean;
    }>,
    successMessage: string,
  ) => {
    if (!organizationId || !settings || savingKey) return;
    setSavingKey(key);
    try {
      const response = await securityApi.update({
        organizationId,
        ...patch,
      });
      setSettings(response.settings ?? null);
      toast.success(successMessage);
    } catch (err) {
      const friendly =
        friendlyErrorMessage(err instanceof Error ? err.message : String(err)) ??
        "Could not update security settings";
      toast.error(friendly);
    } finally {
      setSavingKey(null);
    }
  };

  return (
    <PageContainer>
      <PageHeader title="Authentication" />

      {error && <Notice tone="danger">{error}</Notice>}

      {loading || !settings ? (
        <SettingGroupSkeleton rows={4} />
      ) : (
        <SettingGroup>
          <ToggleRow
            title="Password reset"
            enabled={settings.passwordResetEnabled}
            onChange={togglePasswordReset}
            disabled={!isAdmin || savingKey !== null}
            saving={savingKey === "password_reset_enabled"}
          />
          <ToggleRow
            title="Require MFA for owners and admins"
            enabled={settings.mfaRequiredForAdmins}
            onChange={toggleMfaAdmins}
            disabled={!isAdmin || savingKey !== null}
            saving={savingKey === "mfa_required_for_admins"}
          />
          <ToggleRow
            title="Require MFA for all members"
            description="New members and members invited during the grace window are prompted on first sign in."
            enabled={settings.mfaRequiredForMembers}
            onChange={toggleMfaMembers}
            disabled={!isAdmin || savingKey !== null}
            saving={savingKey === "mfa_required_for_members"}
          />
          <ToggleRow
            title="Delete messages with an account"
            description='Members who delete their account may also delete their own messages and comments. When off, those stay and show "Deleted user" as the author. Applies when the account is erased, not when the member asks.'
            enabled={settings.authoredContentErasureAllowed}
            onChange={toggleAuthoredContentErasure}
            disabled={!isAdmin || savingKey !== null}
            saving={savingKey === "authored_content_erasure_allowed"}
          />
        </SettingGroup>
      )}

      {!isAdmin && (
        <p className="text-sm text-muted-foreground">
          You need owner or admin role to change these settings.
        </p>
      )}
    </PageContainer>
  );
}

interface ToggleRowProps {
  title: string;
  description?: string;
  enabled: boolean;
  onChange: (next: boolean) => void;
  disabled: boolean;
  saving: boolean;
}

function ToggleRow({ title, description, enabled, onChange, disabled, saving }: ToggleRowProps) {
  return (
    <SettingRow title={title} description={description}>
      <ToggleSwitch
        ariaLabel={title}
        enabled={enabled}
        onChange={onChange}
        disabled={disabled || saving}
      />
    </SettingRow>
  );
}
