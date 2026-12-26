import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { ReasonDialog } from "@/components/ui/reason-dialog";
import { friendlyErrorMessage } from "@/config";
import { ReauthFields } from "@/features/auth/components/ReauthFields";
import { BillingNotice } from "@/features/billing/components/BillingNotice";
import { platformUsersApi } from "@/features/platform/api/systemDirectoryApi";
import { DialogError } from "@/features/platform/components/DialogError";
import { TransferOwnershipDialog } from "@/features/platform/components/TransferOwnershipDialog";
import { useOperatorConfirmation } from "@/features/platform/hooks/useOperatorConfirmation";
import {
  deletionChangePrompt,
  deletionChangeRefusal,
  type DeletionChange,
  type DeletionTarget,
} from "@/features/platform/utils/deletionChanges";
import {
  needsNewOwnerFirst,
  organizationsHoldingUp,
  type TransferTarget,
} from "@/features/platform/utils/ownershipTransfer";
import {
  isOperatorConfirmationMissing,
  scheduleDeletionRequest,
} from "@/features/platform/utils/userActions";
import { mayHaveBeenDeleted } from "@/features/settings/utils/accountDeletion";

interface UserDeletionDialogProps {
  user: DeletionTarget;
  onClose: () => void;
  onDone: () => void;
}

function OrganizationsHoldingUp({
  email,
  organizations,
  onTransfer,
}: {
  email: string;
  organizations: TransferTarget[];
  onTransfer: (organization: TransferTarget) => void;
}) {
  if (organizations.length === 0) {
    return (
      <BillingNotice tone="neutral" testId="operator-deletion-owners-cleared">
        A new owner is in place. Schedule the deletion again.
      </BillingNotice>
    );
  }
  return (
    <BillingNotice
      tone="warning"
      title="A new owner comes first"
      testId="operator-deletion-needs-owner"
    >
      <p>Other people work in an organization that only {email} owns.</p>
      <ul className="mt-2 space-y-2">
        {organizations.map((organization) => (
          <li key={organization.id} className="flex items-center justify-between gap-2">
            <span className="min-w-0 truncate font-medium text-foreground">
              {organization.name}
            </span>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="shrink-0"
              onClick={() => onTransfer(organization)}
            >
              Transfer ownership
            </Button>
          </li>
        ))}
      </ul>
    </BillingNotice>
  );
}

/** Mount it per request, so each one starts with both choices off. */
export function ScheduleUserDeletionDialog({ user, onClose, onDone }: UserDeletionDialogProps) {
  const operator = useOperatorConfirmation();
  const [skipGrace, setSkipGrace] = useState(false);
  const [deleteAuthoredContent, setDeleteAuthoredContent] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [holdingUp, setHoldingUp] = useState<TransferTarget[] | null>(null);
  const [transferring, setTransferring] = useState<TransferTarget | null>(null);

  const toggleSkipGrace = (checked: boolean) => {
    setSkipGrace(checked);
    operator.clear();
  };

  const explain = async (error: unknown) => {
    if (operator.takeRefusal(error)) return;
    if (mayHaveBeenDeleted(error)) {
      operator.showError(
        "No answer came back, so the deletion may be scheduled already. Check the account before you try again.",
      );
      onDone();
      return;
    }
    const message = friendlyErrorMessage(error instanceof Error ? error.message : "");
    if (needsNewOwnerFirst(error)) {
      try {
        const { user: detail } = await platformUsersApi.get({ userId: user.id });
        const organizations = organizationsHoldingUp(error, detail?.memberships ?? []);
        if (organizations.length > 0) {
          setHoldingUp(organizations);
          return;
        }
      } catch {
        // The server's refusal names the organizations, so it still says what to do.
      }
    }
    operator.showError(message || "Could not schedule the deletion. Try again.");
  };

  const schedule = async (reason: string) => {
    setSubmitting(true);
    operator.showError(null);
    setHoldingUp(null);
    try {
      await platformUsersApi.scheduleDeletion(
        scheduleDeletionRequest(
          { userId: user.id, reason, skipGrace, deleteAuthoredContent },
          operator.confirmation,
        ),
      );
    } catch (error) {
      await explain(error);
      setSubmitting(false);
      return;
    }
    toast.success(`Deletion scheduled for ${user.email}`);
    onDone();
    onClose();
  };

  return (
    <>
      <ReasonDialog
        isOpen
        onClose={() => {
          if (!submitting) onClose();
        }}
        onConfirm={(reason) => void schedule(reason)}
        title={`Schedule deletion of ${user.email}?`}
        description={
          skipGrace
            ? "Locks the account and ends every session now. The account is erased within the hour and cannot be restored. An organization where it is the only member goes with it, without the 30 day restore window."
            : "Locks the account and ends every session now. The account is erased after the grace period. Until then an account that was active can be restored by its owner signing in."
        }
        confirmSlug={{ slug: user.email }}
        confirmLabel="Schedule deletion"
        variant="danger"
        loading={submitting}
        confirmDisabled={skipGrace && isOperatorConfirmationMissing(operator.confirmation)}
      >
        {holdingUp && (
          <OrganizationsHoldingUp
            email={user.email}
            organizations={holdingUp}
            onTransfer={setTransferring}
          />
        )}
        <Checkbox
          label="Skip the grace period"
          description="Erase the account within the hour. Asks for your own password, because nothing undoes it."
          checked={skipGrace}
          onChange={(event) => toggleSkipGrace(event.target.checked)}
          disabled={submitting}
        />
        {skipGrace && (
          <ReauthFields {...operator.fields} idPrefix="operator-confirm" disabled={submitting} />
        )}
        <DialogError message={operator.error} testId="operator-confirm-error" />
        <Checkbox
          label="Also delete their messages and comments"
          description="Shared documents and projects stay, because other people work in them. This does nothing in an organization that keeps what its members wrote."
          checked={deleteAuthoredContent}
          onChange={(event) => setDeleteAuthoredContent(event.target.checked)}
          disabled={submitting}
        />
      </ReasonDialog>

      {transferring && (
        <TransferOwnershipDialog
          organization={transferring}
          onClose={() => setTransferring(null)}
          onDone={() =>
            setHoldingUp(
              (current) => current?.filter((item) => item.id !== transferring.id) ?? null,
            )
          }
        />
      )}
    </>
  );
}

const CHANGE_CALLS: Record<
  DeletionChange,
  (request: { userId: string; reason: string }) => Promise<unknown>
> = {
  cancel: platformUsersApi.cancelDeletion,
  hold: platformUsersApi.holdDeletion,
  release: platformUsersApi.releaseDeletion,
};

/** Cancels, holds or releases a deletion that is already scheduled. */
export function ChangeUserDeletionDialog({
  change,
  user,
  onClose,
  onDone,
}: UserDeletionDialogProps & { change: DeletionChange }) {
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const prompt = deletionChangePrompt(change, user);

  const run = async (reason: string) => {
    setSubmitting(true);
    setError(null);
    try {
      await CHANGE_CALLS[change]({ userId: user.id, reason });
    } catch (err) {
      const refusal = deletionChangeRefusal(err);
      setSubmitting(false);
      setError(refusal.message);
      // The list behind the dialog still offers what the server no longer accepts.
      if (refusal.outdated) onDone();
      return;
    }
    toast.success(prompt.done);
    onDone();
    onClose();
  };

  return (
    <ReasonDialog
      isOpen
      onClose={() => {
        if (!submitting) onClose();
      }}
      onConfirm={(reason) => void run(reason)}
      title={prompt.title}
      description={prompt.description}
      confirmLabel={prompt.confirmLabel}
      cancelLabel={prompt.cancelLabel}
      variant={prompt.variant}
      loading={submitting}
    >
      <DialogError message={error} testId="user-deletion-error" />
    </ReasonDialog>
  );
}
