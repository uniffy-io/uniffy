import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { toast } from "sonner";
import { useAppDispatch, useAppSelector } from "@/app/hooks";
import { SettingGroup, SettingRow } from "@/components/ui/settings";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { friendlyErrorMessage } from "@/config";
import { expectOrganizationLoss } from "@/config/api";
import { organizationsApi } from "@/features/auth/api/organizationsApi";
import { leaveCurrentOrganizationScope } from "@/features/auth/components/leaveOrganizationScope";

interface LeaveOrganizationCardProps {
  organizationId: string;
  organizationName: string;
}

export function LeaveOrganizationCard({
  organizationId,
  organizationName,
}: LeaveOrganizationCardProps) {
  const dispatch = useAppDispatch();
  const navigate = useNavigate();
  const userId = useAppSelector((state) => state.auth.user?.id ?? null);
  const [confirming, setConfirming] = useState(false);
  const [leaving, setLeaving] = useState(false);

  const consequence = `You lose access to everything in ${organizationName}. An admin can invite you back.`;

  const leave = async () => {
    if (leaving || !userId) return;
    setLeaving(true);
    // The server publishes the revoke before it answers, so the loss is expected from here on.
    const releaseExpectedLoss = expectOrganizationLoss(organizationId);
    try {
      await organizationsApi.leaveOrganization({ organizationId });
    } catch (err) {
      releaseExpectedLoss();
      const message = friendlyErrorMessage(err instanceof Error ? err.message : String(err));
      if (message) toast.error(message);
      setLeaving(false);
      return;
    }
    await leaveCurrentOrganizationScope(dispatch, {
      organizationId,
      userId,
      navigate,
      releaseExpectedLoss,
    });
    toast.success(`You left ${organizationName}.`);
  };

  return (
    <SettingGroup>
      <SettingRow stackOnMobile title="Leave organization" description={consequence}>
        <Button variant="destructive" size="md" onClick={() => setConfirming(true)}>
          Leave organization
        </Button>
      </SettingRow>

      <ConfirmDialog
        isOpen={confirming}
        onClose={() => setConfirming(false)}
        onConfirm={() => void leave()}
        title={`Leave ${organizationName}?`}
        message={consequence}
        confirmLabel="Leave organization"
        variant="danger"
        loading={leaving}
      />
    </SettingGroup>
  );
}
