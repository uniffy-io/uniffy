import { useCallback } from "react";
import { useAppDispatch, useAppSelector } from "@/app/hooks";
import { transferOrganizationOwnership } from "@/features/admin/store/organizationThunks";
import {
  scanUnsyncedEdits,
  usePendingOrganizations,
  useSignOut,
  type PendingOrganization,
} from "@/features/auth/hooks/useSignOut";
import {
  loadAccountDeletionPreview,
  requestAccountDeletion,
  type AccountDeletionRequest,
} from "@/features/settings/store/accountDeletionThunks";
import type { AccountDeletionPreview } from "@/features/settings/utils/accountDeletion";

export interface AccountDeletionControls {
  loadPreview: () => Promise<AccountDeletionPreview>;
  /** The organizations holding edits the deletion would discard, or null when there are none. */
  findUnsyncedEdits: () => Promise<PendingOrganization[] | null>;
  /** Works for the tab's organization only; the server refuses any other organization id. */
  transferOwnership: (organizationId: string, newOwnerUserId: string) => Promise<void>;
  /** Rejects with the server's refusal and leaves the session as it was; resolves signed out. */
  deleteAccount: (request: AccountDeletionRequest) => Promise<void>;
}

export function useAccountDeletion(): AccountDeletionControls {
  const dispatch = useAppDispatch();
  const signOut = useSignOut();
  const listPendingOrganizations = usePendingOrganizations();
  const userId = useAppSelector((state) => state.auth.user?.id ?? null);

  const loadPreview = useCallback(() => dispatch(loadAccountDeletionPreview()), [dispatch]);

  const findUnsyncedEdits = useCallback(async () => {
    if (!(await scanUnsyncedEdits(userId))) return null;
    return listPendingOrganizations();
  }, [listPendingOrganizations, userId]);

  const transferOwnership = useCallback(
    (organizationId: string, newOwnerUserId: string) =>
      dispatch(transferOrganizationOwnership(organizationId, newOwnerUserId)),
    [dispatch],
  );

  const deleteAccount = useCallback(
    async (request: AccountDeletionRequest) => {
      await dispatch(requestAccountDeletion(request));
      await signOut({ discardUnsynced: true, sessionEnded: true });
    },
    [dispatch, signOut],
  );

  return { loadPreview, findUnsyncedEdits, transferOwnership, deleteAccount };
}
