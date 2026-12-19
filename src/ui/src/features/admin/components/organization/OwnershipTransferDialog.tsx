import { useState } from "react";
import { Code, ConnectError } from "@connectrpc/connect";
import { toast } from "sonner";
import { useAppDispatch, useAppSelector } from "@/app/hooks";
import type { Subject } from "@/components/subject";
import { Button } from "@/components/ui/button";
import { Modal, ModalBody, ModalFooter, ModalHeader } from "@/components/ui/modal";
import { friendlyErrorMessage } from "@/config";
import { NewOwnerField } from "@/features/admin/components/organization/NewOwnerField";
import { transferOrganizationOwnership } from "@/features/admin/store/organizationThunks";

/** A refusal that names its reason, such as a new owner whose account is inactive. */
function refusalMessage(error: unknown): string | null {
  if (!(error instanceof ConnectError) || error.code !== Code.PermissionDenied) return null;
  return error.rawMessage || null;
}

interface OwnershipTransferDialogProps {
  organizationId: string;
  organizationName: string;
  onClose: () => void;
  onTransferred: () => void;
}

export function OwnershipTransferDialog({
  organizationId,
  organizationName,
  onClose,
  onTransferred,
}: OwnershipTransferDialogProps) {
  const dispatch = useAppDispatch();
  const currentUserId = useAppSelector((state) => state.auth.user?.id ?? null);
  const [selected, setSelected] = useState<Subject | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);

  // Only the owner opens this dialog, so leaving out the current user leaves out the owner.
  const excludeIds = currentUserId ? [currentUserId] : [];

  const pick = (subject: Subject | null) => {
    setSelected(subject);
    setRefusal(null);
  };

  const transfer = async () => {
    if (!selected || submitting) return;
    setSubmitting(true);
    setRefusal(null);
    try {
      await dispatch(transferOrganizationOwnership(organizationId, selected.id));
      toast.success(`${selected.name} now owns ${organizationName}.`);
      onTransferred();
    } catch (err) {
      setSubmitting(false);
      const message = refusalMessage(err);
      if (message) {
        setRefusal(message);
        return;
      }
      const friendly = friendlyErrorMessage(err instanceof Error ? err.message : String(err));
      if (friendly) toast.error(friendly);
    }
  };

  const refusalNotice = refusal && (
    <p className="text-sm text-destructive" role="alert">
      {refusal}
    </p>
  );

  return (
    <Modal onClose={onClose} closeDisabled={submitting} maxWidth="max-w-lg">
      <ModalHeader
        title="Transfer ownership"
        description={confirming ? undefined : `Pick the member who will own ${organizationName}.`}
      />

      {confirming && selected ? (
        <ModalBody>
          <p className="text-sm text-foreground">
            {selected.name} becomes the owner. You stay as an admin.
          </p>
          <p className="text-sm text-muted-foreground">
            Only the owner can transfer ownership or delete the organization.
          </p>
          {refusalNotice}
        </ModalBody>
      ) : (
        <ModalBody>
          <NewOwnerField selected={selected} onPick={pick} excludeIds={excludeIds} autoFocus />
          {refusalNotice}
        </ModalBody>
      )}

      <ModalFooter>
        {confirming ? (
          <>
            <Button variant="ghost" onClick={() => setConfirming(false)} disabled={submitting}>
              Back
            </Button>
            <Button
              variant="warning"
              onClick={() => void transfer()}
              disabled={refusal !== null}
              loading={submitting}
            >
              {submitting ? "Transferring..." : "Transfer ownership"}
            </Button>
          </>
        ) : (
          <>
            <Button variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button onClick={() => setConfirming(true)} disabled={!selected || refusal !== null}>
              Continue
            </Button>
          </>
        )}
      </ModalFooter>
    </Modal>
  );
}
