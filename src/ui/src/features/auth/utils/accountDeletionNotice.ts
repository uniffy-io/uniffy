import { formatDateTimeWithZone } from "@/shared/utils/dateFormatting";

/**
 * What the sign-in page tells a tab that asked to delete its account. Kept per tab in
 * sessionStorage, since a dead session may reload the page on its way to `/auth`.
 */
const STORAGE_KEY = "uniffy:account-deletion-notice";

export interface AccountDeletionNotice {
  /** ISO time of the erasure, or null when the server named none. */
  scheduledFor: string | null;
  /** No waiting period applies, so signing in cannot restore the account. */
  immediate: boolean;
  /** No answer to the request arrived, so it may or may not have gone through. */
  unconfirmed?: boolean;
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
      ...(parsed.unconfirmed === true ? { unconfirmed: true } : {}),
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
  if (notice.unconfirmed) {
    return notice.immediate
      ? "Your request to delete your account got no answer, so it may have gone through. Sign in to find out. If that no longer works, the account is being deleted."
      : "Your request to delete your account got no answer, so it may have gone through. Sign in to find out. If the account is scheduled for deletion, you can restore it there.";
  }
  if (notice.immediate) return "Your account is being deleted. This cannot be undone.";
  if (!notice.scheduledFor) {
    return "Your account is scheduled for deletion. Sign in before then to restore it.";
  }
  return `Your account is scheduled for deletion on ${formatDateTimeWithZone(notice.scheduledFor)}. Sign in before then to restore it.`;
}
