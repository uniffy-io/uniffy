import { formatDateFull } from "@/shared/utils/dateFormatting";

/**
 * What the sign-in page tells a tab whose account was just scheduled for deletion. Kept per tab
 * in sessionStorage, since a dead session may reload the page on its way to `/auth`.
 */
const STORAGE_KEY = "uniffy:account-deletion-notice";

export interface AccountDeletionNotice {
  /** ISO time of the erasure, or null when the server named none. */
  scheduledFor: string | null;
  /** No waiting period applies, so signing in cannot restore the account. */
  immediate: boolean;
}

export function writeAccountDeletionNotice(notice: AccountDeletionNotice): void {
  try {
    sessionStorage.setItem(STORAGE_KEY, JSON.stringify(notice));
  } catch {
    // Storage can be unavailable (private mode, quota); the sign-in page then shows no notice.
  }
}

export function readAccountDeletionNotice(): AccountDeletionNotice | null {
  try {
    const raw = sessionStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<AccountDeletionNotice>;
    return {
      scheduledFor: typeof parsed.scheduledFor === "string" ? parsed.scheduledFor : null,
      immediate: parsed.immediate === true,
    };
  } catch {
    return null;
  }
}

export function clearAccountDeletionNotice(): void {
  try {
    sessionStorage.removeItem(STORAGE_KEY);
  } catch {
    // Storage can be unavailable (private mode, quota); nothing to clear then.
  }
}

export function accountDeletionNoticeMessage(notice: AccountDeletionNotice): string {
  if (notice.immediate) return "Your account is being deleted. This cannot be undone.";
  if (!notice.scheduledFor) {
    return "Your account is scheduled for deletion. Sign in before then to restore it.";
  }
  return `Your account is scheduled for deletion on ${formatDateFull(notice.scheduledFor)}. Sign in before then to restore it.`;
}
