import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { findUnsyncedOrganizations } from "@core/auth/sessionEvents";
import { useAuth } from "@core/providers/AuthContext";
import {
  confirmDiscardUnsyncedEdits,
  type UnsyncedEditsWording,
} from "@features/auth/unsyncedEditsPrompt";
import { MY_ORGANIZATIONS_QUERY_KEY } from "@features/auth/useMyOrganizations";
import { accountDeletionApi } from "@features/you/accountDeletionApi";
import {
  DELETION_UNCONFIRMED_MESSAGE,
  deletionScheduledNotice,
  deletionUnconfirmed,
  deletionUnconfirmedNotice,
  deletionUnsupported,
  noticeShownUntil,
  describeDeletionRefusal,
  toDeleteAccountRequest,
  type DeletionForm,
} from "@features/you/accountDeletionForm";
import {
  toAccountDeletionPreview,
  toOwnerCandidateList,
  toScheduledDate,
  type AccountDeletionPreview,
} from "@features/you/accountDeletionSerializer";
import { useDebouncedValue } from "@shared/hooks/useDebouncedValue";

const PREVIEW_QUERY_KEY = ["account-deletion", "preview"];
const OWNER_CANDIDATES_QUERY_KEY = ["account-deletion", "owner-candidates"];

const DELETE_ACCOUNT_WORDING: UnsyncedEditsWording = {
  consequence: "Deleting your account deletes them.",
  alternative: "delete your account to discard them",
  discardLabel: "Discard and continue",
};

export function useAccountDeletionPreview() {
  const { isAuthenticated } = useAuth();
  return useQuery({
    queryKey: PREVIEW_QUERY_KEY,
    queryFn: accountDeletionApi.getPreview,
    select: toAccountDeletionPreview,
    enabled: isAuthenticated,
    // The outcome follows memberships and the erasure date follows the clock, so a cached
    // preview is never shown as current.
    staleTime: 0,
    refetchOnMount: "always",
    retry: (failures, error) => failures < 1 && !deletionUnsupported(error),
  });
}

/** Members who can take over the organization the session is in. */
export function useOwnerCandidates({
  organizationId,
  search,
  enabled,
}: {
  organizationId: string | null;
  search: string;
  enabled: boolean;
}) {
  const { user } = useAuth();
  const term = useDebouncedValue(search.trim(), 250);
  return useQuery({
    queryKey: [...OWNER_CANDIDATES_QUERY_KEY, organizationId, term],
    queryFn: () =>
      accountDeletionApi.listOwnerCandidates({ organizationId: organizationId!, search: term }),
    select: (response) => toOwnerCandidateList(response, user?.id),
    enabled: enabled && !!organizationId,
  });
}

export function useTransferOwnership() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: accountDeletionApi.transferOwnership,
    // A refusal can mean the roster or the ownership changed, so both outcomes reload.
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: PREVIEW_QUERY_KEY });
      void queryClient.invalidateQueries({ queryKey: OWNER_CANDIDATES_QUERY_KEY });
      void queryClient.invalidateQueries({ queryKey: MY_ORGANIZATIONS_QUERY_KEY });
    },
  });
}

/**
 * Schedules the account for erasure, asking first when edits only this device holds would be
 * lost, then clears this device the way sign-out does. A refusal leaves the session untouched.
 */
export function useDeleteAccount() {
  const { user, organizationId, selectOrganization, logout, setSignInNotice } = useAuth();
  const queryClient = useQueryClient();
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (form: DeletionForm, preview: AccountDeletionPreview) => {
    if (!user || submitting) return;
    setSubmitting(true);
    setError(null);
    try {
      const unsynced = await findUnsyncedOrganizations(user.id);
      if (unsynced) {
        const discard = await confirmDiscardUnsyncedEdits({
          organizationIds: unsynced,
          currentOrganizationId: organizationId,
          selectOrganization,
          wording: DELETE_ACCOUNT_WORDING,
        });
        if (!discard) return;
      }

      // Stored before the call: another request may meet the dead session first, and when the
      // answer is lost or the app is closed this is the only trace of what may have happened.
      setSignInNotice(deletionUnconfirmedNotice(preview.graceDays), {
        until: noticeShownUntil(null, 0),
      });
      let scheduledFor: Date | null;
      try {
        scheduledFor = toScheduledDate(
          await accountDeletionApi.deleteMyAccount(toDeleteAccountRequest(form, preview)),
        );
      } catch (err) {
        if (deletionUnconfirmed(err)) {
          // A deletion that went through ended this session. The refused preview then signs this
          // device out, and the notice waits on the sign-in screen.
          const signedIn = await accountDeletionApi.getPreview().then(
            () => true,
            () => false,
          );
          if (signedIn) setSignInNotice(null);
          setError(DELETION_UNCONFIRMED_MESSAGE);
          return;
        }
        setSignInNotice(null);
        const refusal = describeDeletionRefusal(err, preview);
        setError(refusal.message);
        if (refusal.previewStale) {
          void queryClient.invalidateQueries({ queryKey: PREVIEW_QUERY_KEY });
        }
        return;
      }

      // Set before the cleanup, because the server has already ended every session and any request
      // may route to the sign-in screen from here on.
      setSignInNotice(deletionScheduledNotice(scheduledFor, preview.graceDays), {
        until: noticeShownUntil(scheduledFor, preview.graceDays),
      });
      try {
        await logout({ discardUnsynced: true });
      } catch {
        // The session is dead on the server either way; its next refused request signs this
        // device out.
      }
    } finally {
      setSubmitting(false);
    }
  };

  return { submit, submitting, error, clearError: () => setError(null) };
}
