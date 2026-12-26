import { useEffect, useState } from "react";
import { toast } from "sonner";
import { useAppSelector } from "@/app/hooks";
import type { Subject } from "@/components/subject";
import { ReasonDialog } from "@/components/ui/reason-dialog";
import { NewOwnerField } from "@/features/admin/components/organization/NewOwnerField";
import { ReauthFields } from "@/features/auth/components/ReauthFields";
import { platformOrgsApi } from "@/features/platform/api/systemDirectoryApi";
import { DialogError } from "@/features/platform/components/DialogError";
import { OrganizationMemberSearch } from "@/features/platform/components/OrganizationMemberSearch";
import { useOperatorConfirmation } from "@/features/platform/hooks/useOperatorConfirmation";
import {
  transferRefusalMessage,
  transferRequest,
  type TransferTarget,
} from "@/features/platform/utils/ownershipTransfer";
import { isOperatorConfirmationMissing } from "@/features/platform/utils/userActions";
import { joinNames } from "@/shared/utils/nameList";

interface TransferOwnershipDialogProps {
  organization: TransferTarget;
  onClose: () => void;
  onDone: () => void;
}

/** For an owner who cannot hand over: locked out, gone, or in a suspended organization. */
export function TransferOwnershipDialog({
  organization,
  onClose,
  onDone,
}: TransferOwnershipDialogProps) {
  const operatorId = useAppSelector((state) => state.auth.user?.id ?? null);
  const operator = useOperatorConfirmation();
  const [owners, setOwners] = useState<{ id: string; name: string }[]>([]);
  const [newOwner, setNewOwner] = useState<Subject | null>(null);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    let cancelled = false;
    // Only names the current owners and leaves them out of the search; the server checks both.
    platformOrgsApi.get({ organizationId: organization.id }).then(
      ({ organization: detail }) => {
        if (cancelled || !detail) return;
        setOwners(
          detail.owners.map((owner) => ({ id: owner.userId, name: owner.fullName || owner.email })),
        );
      },
      () => undefined,
    );
    return () => {
      cancelled = true;
    };
  }, [organization.id]);

  const transfer = async (reason: string) => {
    if (!newOwner) return;
    setSubmitting(true);
    operator.showError(null);
    try {
      await platformOrgsApi.transferOwnership(
        transferRequest(
          { organizationId: organization.id, newOwnerUserId: newOwner.id, reason },
          operator.confirmation,
        ),
      );
    } catch (error) {
      setSubmitting(false);
      if (!operator.takeRefusal(error)) operator.showError(transferRefusalMessage(error));
      return;
    }
    toast.success(`${newOwner.name} now owns ${organization.name}.`);
    onDone();
    onClose();
  };

  const excludeIds = [...owners.map((owner) => owner.id), ...(operatorId ? [operatorId] : [])];
  const currentOwners =
    owners.length > 0 ? ` (${joinNames(owners.map((owner) => owner.name))})` : "";

  return (
    <ReasonDialog
      isOpen
      onClose={() => {
        if (!submitting) onClose();
      }}
      onConfirm={(reason) => void transfer(reason)}
      title={`Transfer ownership of ${organization.name}`}
      description={`The person you pick becomes the only owner. All current owners${currentOwners} become administrators. You gain no access to the organization. Confirm with your own password.`}
      reasonLabel="Reason, which the organization's administrators can read in their audit log"
      reasonPlaceholder="Why an operator makes this change"
      confirmLabel="Transfer ownership"
      variant="warning"
      loading={submitting}
      confirmDisabled={!newOwner || isOperatorConfirmationMissing(operator.confirmation)}
    >
      <NewOwnerField
        selected={newOwner}
        onPick={(person) => {
          setNewOwner(person);
          operator.showError(null);
        }}
        excludeIds={excludeIds}
        disabled={submitting}
        renderSearch={(inputId) => (
          <OrganizationMemberSearch
            organization={organization}
            inputId={inputId}
            excludeIds={excludeIds}
            onPick={setNewOwner}
            disabled={submitting}
          />
        )}
      />
      <ReauthFields {...operator.fields} idPrefix="transfer-confirm" disabled={submitting} />
      <DialogError message={operator.error} testId="transfer-ownership-error" />
    </ReasonDialog>
  );
}
