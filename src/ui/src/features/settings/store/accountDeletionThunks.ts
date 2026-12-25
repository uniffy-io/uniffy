import type { ThunkAction, UnknownAction } from "@reduxjs/toolkit";
import { timestampDate } from "@bufbuild/protobuf/wkt";
import type { RootState } from "@/app/store";
import {
  clearAccountDeletionNotice,
  writeAccountDeletionNotice,
} from "@/features/auth/utils/accountDeletionNotice";
import type { SecondFactorMethod } from "@/features/auth/utils/secondFactor";
import { usersApi } from "@/features/settings/api/usersApi";
import {
  mayHaveBeenDeleted,
  summarizeDeletionPreview,
  type AccountDeletionPreview,
} from "@/features/settings/utils/accountDeletion";

/** Each rejects with the server's ConnectError and no toast, so the dialog places the message. */
type AccountDeletionAction<T> = ThunkAction<Promise<T>, RootState, undefined, UnknownAction>;

export function loadAccountDeletionPreview(): AccountDeletionAction<AccountDeletionPreview> {
  return async () => summarizeDeletionPreview(await usersApi.getAccountDeletionPreview());
}

export interface AccountDeletionRequest {
  password: string;
  /** Sent only when the account has two-factor authentication on. */
  secondFactor?: { code: string; method: SecondFactorMethod };
  deleteAuthoredContent: boolean;
  /** The waiting period the preview showed; zero means the sign-in page cannot offer a restore. */
  graceDays: number;
}

/**
 * Once this resolves the server has locked the account and ended every session, so the caller
 * only clears this device. The sign-in notice is stored before the call: another request may meet
 * the dead session and reload the tab first, and an answer that never arrives leaves the notice
 * as the only trace of what may have happened.
 */
export function requestAccountDeletion(
  request: AccountDeletionRequest,
): AccountDeletionAction<void> {
  return async () => {
    const immediate = request.graceDays <= 0;
    writeAccountDeletionNotice({ scheduledFor: null, immediate, unconfirmed: true });
    const response = await usersApi
      .deleteMyAccount({
        password: request.password,
        secondFactorCode: request.secondFactor?.code,
        secondFactorMethod: request.secondFactor?.method,
        deleteAuthoredContent: request.deleteAuthoredContent,
      })
      .catch((error: unknown) => {
        if (!mayHaveBeenDeleted(error)) clearAccountDeletionNotice();
        throw error;
      });
    writeAccountDeletionNotice({
      scheduledFor: response.scheduledFor
        ? timestampDate(response.scheduledFor).toISOString()
        : null,
      immediate,
    });
  };
}
