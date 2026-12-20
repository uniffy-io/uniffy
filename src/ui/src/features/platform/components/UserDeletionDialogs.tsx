import { useEffect, useState } from "react";
import { toast } from "sonner";
import { useAppSelector } from "@/app/hooks";
import { Checkbox } from "@/components/ui/checkbox";
import { ReasonDialog } from "@/components/ui/reason-dialog";
import { friendlyErrorMessage } from "@/config";
import { ReauthFields } from "@/features/auth/components/ReauthFields";
import type { SecondFactorMethod } from "@/features/auth/utils/secondFactor";
import { mfaClient } from "@/features/mfa/api/mfaApi";
import { platformUsersApi } from "@/features/platform/api/systemDirectoryApi";
import {
  isOperatorConfirmationMissing,
  scheduleDeletionRequest,
} from "@/features/platform/utils/userActions";
import { deletionRefusal } from "@/features/settings/utils/accountDeletion";

/** The account an operator is acting on. */
export interface DeletionTarget {
  id: string;
  email: string;
}

interface UserDeletionDialogProps {
  user: DeletionTarget;
  onClose: () => void;
  onDone: () => void;
}

/** Mount it per request, so each one starts with both choices off. */
export function ScheduleUserDeletionDialog({ user, onClose, onDone }: UserDeletionDialogProps) {
  const operatorEmail = useAppSelector((state) => state.auth.user?.email ?? "");
  const [skipGrace, setSkipGrace] = useState(false);
  const [deleteAuthoredContent, setDeleteAuthoredContent] = useState(false);
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [method, setMethod] = useState<SecondFactorMethod>("totp");
  const [secondFactorRequired, setSecondFactorRequired] = useState(false);
  const [confirmError, setConfirmError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    let cancelled = false;
    // Only saves a refused first attempt: the server asks for the code either way.
    mfaClient.getMfaStatus({}).then(
      (status) => {
        if (!cancelled && status.enabled) setSecondFactorRequired(true);
      },
      () => undefined,
    );
    return () => {
      cancelled = true;
    };
  }, []);

  const toggleSkipGrace = (checked: boolean) => {
    setSkipGrace(checked);
    setPassword("");
    setCode("");
    setConfirmError(null);
  };

  const confirmation = { password, code, method, secondFactorRequired };

  const schedule = async (reason: string) => {
    setSubmitting(true);
    setConfirmError(null);
    try {
      await platformUsersApi.scheduleDeletion(
        scheduleDeletionRequest(
          { userId: user.id, reason, skipGrace, deleteAuthoredContent },
          confirmation,
        ),
      );
    } catch (error) {
      setSubmitting(false);
      const refusal = deletionRefusal(error, { secondFactorRequired });
      if (refusal.kind === "signed-out") return;
      if (refusal.kind === "second-factor-required") setSecondFactorRequired(true);
      if (
        refusal.kind === "credentials" ||
        refusal.kind === "second-factor-required" ||
        refusal.kind === "throttled"
      ) {
        setConfirmError(refusal.message);
        return;
      }
      const message = friendlyErrorMessage(error instanceof Error ? error.message : "");
      if (message) toast.error(message);
      return;
    }
    toast.success(`Deletion scheduled for ${user.email}`);
    onDone();
    onClose();
  };

  return (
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
      confirmDisabled={isOperatorConfirmationMissing(skipGrace, confirmation)}
    >
      <Checkbox
        label="Skip the grace period"
        description="Erase the account within the hour. Asks for your own password, because nothing undoes it."
        checked={skipGrace}
        onChange={(event) => toggleSkipGrace(event.target.checked)}
        disabled={submitting}
      />
      {skipGrace && (
        <ReauthFields
          idPrefix="operator-confirm"
          email={operatorEmail}
          secondFactorRequired={secondFactorRequired}
          password={password}
          onPasswordChange={setPassword}
          code={code}
          onCodeChange={setCode}
          method={method}
          onMethodChange={(next) => {
            setMethod(next);
            setCode("");
            setConfirmError(null);
          }}
          disabled={submitting}
        />
      )}
      {confirmError && (
        <div
          role="alert"
          className="rounded-md border border-red-500/40 bg-red-50 px-3 py-2 text-sm text-red-700 dark:bg-red-900/20 dark:text-red-300"
          data-testid="operator-confirm-error"
        >
          {confirmError}
        </div>
      )}
      <Checkbox
        label="Also delete their messages and comments"
        description="Shared documents and projects stay, because other people work in them."
        checked={deleteAuthoredContent}
        onChange={(event) => setDeleteAuthoredContent(event.target.checked)}
        disabled={submitting}
      />
    </ReasonDialog>
  );
}

export function CancelUserDeletionDialog({ user, onClose, onDone }: UserDeletionDialogProps) {
  const [submitting, setSubmitting] = useState(false);

  const cancel = async (reason: string) => {
    setSubmitting(true);
    try {
      await platformUsersApi.cancelDeletion({ userId: user.id, reason });
    } catch (error) {
      const message = friendlyErrorMessage(error instanceof Error ? error.message : "");
      if (message) toast.error(message);
      setSubmitting(false);
      return;
    }
    toast.success(`Deletion cancelled for ${user.email}`);
    onDone();
    onClose();
  };

  return (
    <ReasonDialog
      isOpen
      onClose={() => {
        if (!submitting) onClose();
      }}
      onConfirm={(reason) => void cancel(reason)}
      title={`Cancel deletion of ${user.email}?`}
      description="Stops the erasure. The account returns to the state it was in before, active or deactivated."
      confirmLabel="Cancel deletion"
      cancelLabel="Keep scheduled"
      variant="warning"
      loading={submitting}
    />
  );
}
