import { useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Modal, ModalBody, ModalFooter, ModalHeader } from "@/components/ui/modal";
import { friendlyErrorMessage } from "@/config";
import {
  pendingOrganizationNames,
  type PendingOrganization,
} from "@/features/auth/hooks/useSignOut";
import type { SecondFactorMethod } from "@/features/auth/utils/secondFactor";
import { DeletionBlockersStep } from "@/features/settings/components/account-deletion/DeletionBlockersStep";
import { DeletionConfirmStep } from "@/features/settings/components/account-deletion/DeletionConfirmStep";
import { DeletionReviewStep } from "@/features/settings/components/account-deletion/DeletionReviewStep";
import { useAccountDeletion } from "@/features/settings/hooks/useAccountDeletion";
import {
  authoredContentChoice,
  deletionRefusal,
  isDeletionBlocked,
  isDeletionConfirmed,
  type AccountDeletionPreview,
  type DeletionConfirmation,
  type DeletionRefusal,
} from "@/features/settings/utils/accountDeletion";

type Step = "review" | "blockers" | "confirm";

type PreviewState =
  | { status: "loading" }
  | { status: "error"; message: string }
  | { status: "ready"; preview: AccountDeletionPreview };

const STEP_DESCRIPTION: Record<Step, string> = {
  review: "What happens when you delete your account.",
  blockers: "Sort these out before you delete your account.",
  confirm: "Confirm it is you.",
};

function previewFailure(error: unknown): PreviewState {
  const raw = error instanceof Error ? error.message : "";
  return {
    status: "error",
    message: friendlyErrorMessage(raw) || "Could not load your account details. Try again.",
  };
}

const EMPTY_CONFIRMATION: DeletionConfirmation = { password: "", code: "", typedEmail: "" };

interface DeleteAccountDialogProps {
  email: string;
  onClose: () => void;
}

export function DeleteAccountDialog({ email, onClose }: DeleteAccountDialogProps) {
  const { loadPreview, findUnsyncedEdits, transferOwnership, deleteAccount } = useAccountDeletion();
  const [state, setState] = useState<PreviewState>({ status: "loading" });
  const [step, setStep] = useState<Step>("review");
  const [deleteAuthoredContent, setDeleteAuthoredContent] = useState(false);
  const [confirmation, setConfirmation] = useState(EMPTY_CONFIRMATION);
  const [method, setMethod] = useState<SecondFactorMethod>("totp");
  // The server can ask for a code the preview did not announce, such as two-factor turned on since.
  const [codeDemanded, setCodeDemanded] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [refusal, setRefusal] = useState<DeletionRefusal | null>(null);
  const [unsynced, setUnsynced] = useState<PendingOrganization[] | null>(null);

  const reload = useCallback(async (): Promise<AccountDeletionPreview | null> => {
    try {
      const preview = await loadPreview();
      setState({ status: "ready", preview });
      return preview;
    } catch (err) {
      setState(previewFailure(err));
      return null;
    }
  }, [loadPreview]);

  useEffect(() => {
    let cancelled = false;
    loadPreview().then(
      (preview) => {
        if (!cancelled) setState({ status: "ready", preview });
      },
      (err: unknown) => {
        if (!cancelled) setState(previewFailure(err));
      },
    );
    return () => {
      cancelled = true;
    };
  }, [loadPreview]);

  const preview = state.status === "ready" ? state.preview : null;
  const blocked = preview ? isDeletionBlocked(preview) : false;
  const secondFactorRequired = (preview?.secondFactorRequired ?? false) || codeDemanded;
  const confirmed = isDeletionConfirmed(confirmation, { email, secondFactorRequired });

  const retry = () => {
    setState({ status: "loading" });
    void reload();
  };

  const submit = async (discardUnsynced: boolean) => {
    if (!preview || !confirmed || submitting) return;
    setSubmitting(true);
    setRefusal(null);
    // Checked before the request: a refused request must leave those edits where they are.
    if (!discardUnsynced) {
      const pending = await findUnsyncedEdits();
      if (pending) {
        setUnsynced(pending);
        setSubmitting(false);
        return;
      }
    }
    try {
      await deleteAccount({
        password: confirmation.password,
        secondFactor: secondFactorRequired ? { code: confirmation.code.trim(), method } : undefined,
        deleteAuthoredContent: authoredContentChoice(preview).available && deleteAuthoredContent,
        graceDays: preview.graceDays,
      });
    } catch (err) {
      const refused = deletionRefusal(err, { secondFactorRequired });
      setSubmitting(false);
      // The server spends the code before it looks at the rest.
      setConfirmation((current) => ({ ...current, code: "" }));
      if (refused.kind === "signed-out") return;
      if (refused.kind === "blocked") {
        const fresh = await reload();
        if (fresh && isDeletionBlocked(fresh)) setStep("blockers");
        else setRefusal({ ...refused, message: "Something changed on your account. Try again." });
        return;
      }
      if (refused.kind === "second-factor-required") setCodeDemanded(true);
      setRefusal(refused);
    }
  };

  const changeMethod = (next: SecondFactorMethod) => {
    setMethod(next);
    setConfirmation((current) => ({ ...current, code: "" }));
    setRefusal(null);
  };

  return (
    <Modal onClose={onClose} closeDisabled={submitting} maxWidth="max-w-lg">
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (step === "confirm") void submit(false);
        }}
        data-testid="delete-account-dialog"
        data-step={preview ? step : state.status}
      >
        <ModalHeader
          title="Delete account"
          description={preview ? STEP_DESCRIPTION[step] : undefined}
        />

        <ModalBody>
          {state.status === "loading" && (
            <p className="py-6 text-center text-sm text-muted-foreground">Loading...</p>
          )}
          {state.status === "error" && (
            <p className="text-sm text-destructive" role="alert">
              {state.message}
            </p>
          )}
          {preview && step === "review" && (
            <DeletionReviewStep
              preview={preview}
              deleteAuthoredContent={deleteAuthoredContent}
              onDeleteAuthoredContentChange={setDeleteAuthoredContent}
            />
          )}
          {preview && step === "blockers" && (
            <DeletionBlockersStep
              preview={preview}
              onTransfer={transferOwnership}
              onTransferred={async () => {
                await reload();
              }}
            />
          )}
          {preview && step === "confirm" && (
            <DeletionConfirmStep
              preview={preview}
              email={email}
              secondFactorRequired={secondFactorRequired}
              confirmation={confirmation}
              onChange={(changes) => {
                setConfirmation((current) => ({ ...current, ...changes }));
                // Retyping corrects a refusal, but does not make a lost answer arrive.
                setRefusal((current) => (current?.kind === "unconfirmed" ? current : null));
              }}
              method={method}
              onMethodChange={changeMethod}
              refusal={refusal}
              disabled={submitting}
            />
          )}
        </ModalBody>

        <ModalFooter>
          {!preview && (
            <>
              <Button type="button" variant="ghost" onClick={onClose}>
                Close
              </Button>
              {state.status === "error" && (
                <Button type="button" onClick={retry}>
                  Try again
                </Button>
              )}
            </>
          )}
          {preview && step === "review" && (
            <>
              <Button type="button" variant="ghost" onClick={onClose}>
                Cancel
              </Button>
              <Button
                type="button"
                onClick={() => setStep(blocked ? "blockers" : "confirm")}
                data-testid="delete-account-continue"
              >
                Continue
              </Button>
            </>
          )}
          {preview && step === "blockers" && (
            <>
              <Button type="button" variant="ghost" onClick={() => setStep("review")}>
                Back
              </Button>
              <Button
                type="button"
                onClick={() => setStep("confirm")}
                disabled={blocked}
                data-testid="delete-account-continue"
              >
                Continue
              </Button>
            </>
          )}
          {preview && step === "confirm" && (
            <>
              <Button
                type="button"
                variant="ghost"
                onClick={() => setStep(blocked ? "blockers" : "review")}
                disabled={submitting}
              >
                Back
              </Button>
              <Button
                type="submit"
                variant="destructive"
                disabled={!confirmed}
                loading={submitting}
                data-testid="delete-account-submit"
              >
                {submitting ? "Deleting..." : "Delete account"}
              </Button>
            </>
          )}
        </ModalFooter>
      </form>

      <ConfirmDialog
        isOpen={unsynced !== null}
        onClose={() => setUnsynced(null)}
        onConfirm={() => {
          setUnsynced(null);
          void submit(true);
        }}
        title="Discard unsynced edits?"
        message={
          unsynced && unsynced.length > 0
            ? `Edits in ${pendingOrganizationNames(unsynced)} have not reached the server yet. Deleting your account now discards them.`
            : "Some edits have not reached the server yet. Deleting your account now discards them."
        }
        confirmLabel="Discard and delete"
        cancelLabel="Keep edits"
        variant="danger"
      />
    </Modal>
  );
}
