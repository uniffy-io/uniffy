import { Button } from "@/components/ui/button";
import { formatDateShort, formatRelativeTime } from "@/shared/utils/dateFormatting";
import { StatusPill } from "@/components/ui/status-pill";
import { Notice } from "@/components/ui/notice";
import { SettingGroup, SettingRow, SettingGroupSkeleton } from "@/components/ui/settings";
import { PageSection } from "@/components/ui/page";
import { Modal, ModalBody, ModalHeader } from "@/components/ui/modal";
import { useCallback, useEffect, useState } from "react";

import { friendlyErrorMessage } from "@/config";
import { mfaClient } from "@/features/mfa/api/mfaApi";
import { DisableMfaDialog } from "@/features/mfa/components/DisableMfaDialog";
import { EnrollmentWizard } from "@/features/mfa/components/EnrollmentWizard";
import { RegenerateCodesDialog } from "@/features/mfa/components/RegenerateCodesDialog";

import type { GetMfaStatusResponse } from "@uniffy/proto/auth/v1/mfa_pb";

type StatusSnapshot = {
  enabled: boolean;
  enrolledAt: Date | null;
  lastUsedAt: Date | null;
  remainingRecoveryCodes: number;
};

function toSnapshot(s: GetMfaStatusResponse): StatusSnapshot {
  const toDate = (t?: { seconds: bigint; nanos: number }) =>
    t ? new Date(Number(t.seconds) * 1000 + Math.floor(t.nanos / 1_000_000)) : null;
  return {
    enabled: s.enabled,
    enrolledAt: toDate(s.enrolledAt),
    lastUsedAt: toDate(s.lastUsedAt),
    remainingRecoveryCodes: s.remainingRecoveryCodes,
  };
}

const LOW_RECOVERY_THRESHOLD = 3;

export function MfaSettingsCard() {
  const [status, setStatus] = useState<StatusSnapshot | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [showWizard, setShowWizard] = useState(false);
  const [showDisable, setShowDisable] = useState(false);
  const [showRegenerate, setShowRegenerate] = useState(false);

  const refresh = useCallback(async () => {
    try {
      const response = await mfaClient.getMfaStatus({});
      setStatus(toSnapshot(response));
    } catch (err: unknown) {
      const raw = err instanceof Error ? err.message : "Failed to load MFA status";
      setError(friendlyErrorMessage(raw) || raw);
    }
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react/react-compiler -- initial fetch syncs with backend
    refresh();
  }, [refresh]);

  return (
    <PageSection title="Two factor authentication">
      {error && <Notice tone="danger">{error}</Notice>}
      {!status && !error && <SettingGroupSkeleton rows={1} />}

      {status && !status.enabled && (
        <SettingGroup>
          <SettingRow title="Authenticator app">
            <Button size="md" onClick={() => setShowWizard(true)}>
              Enable
            </Button>
          </SettingRow>
        </SettingGroup>
      )}

      {status?.enabled && status.remainingRecoveryCodes <= LOW_RECOVERY_THRESHOLD && (
        <Notice tone="warning" title="Few recovery codes left">
          Regenerate them before you lose your authenticator.
        </Notice>
      )}

      {status?.enabled && (
        <SettingGroup>
          <SettingRow
            stackOnMobile
            title="Authenticator app"
            badge={<StatusPill tone="success">Enabled</StatusPill>}
            description={`Enrolled ${status.enrolledAt ? formatDateShort(status.enrolledAt.toISOString()) : "-"}. Last used ${status.lastUsedAt ? formatRelativeTime(status.lastUsedAt.toISOString()) : "never"}.`}
          >
            <Button variant="destructive" size="md" onClick={() => setShowDisable(true)}>
              Disable
            </Button>
          </SettingRow>
          <SettingRow
            stackOnMobile
            title="Recovery codes"
            description={`${status.remainingRecoveryCodes} of 10 left.`}
          >
            <Button variant="outline" size="md" onClick={() => setShowRegenerate(true)}>
              Regenerate
            </Button>
          </SettingRow>
        </SettingGroup>
      )}

      {showWizard && (
        <Modal onClose={() => setShowWizard(false)} maxWidth="max-w-2xl">
          <ModalHeader
            title="Enable two factor authentication"
            onClose={() => setShowWizard(false)}
          />
          <ModalBody>
            <EnrollmentWizard
              renewsSession
              onCancel={() => setShowWizard(false)}
              onComplete={async () => {
                setShowWizard(false);
                await refresh();
              }}
            />
          </ModalBody>
        </Modal>
      )}

      {showDisable && (
        <DisableMfaDialog
          onClose={() => setShowDisable(false)}
          onDisabled={async () => {
            setShowDisable(false);
            await refresh();
          }}
        />
      )}

      {showRegenerate && (
        <RegenerateCodesDialog onClose={() => setShowRegenerate(false)} onRegenerated={refresh} />
      )}
    </PageSection>
  );
}
