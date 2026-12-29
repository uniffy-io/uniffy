/** The tab identity and the account and organization this tab's upload rows are stamped with. */

import type { UploadScope } from "@/features/files/upload/uploadTypes";
import { randomUUID } from "@/shared/utils/uuid";

const TAB_ID_KEY = "uniffy:uploads:tab";

// sessionStorage outlives a reload of the same tab, so the tab still recognizes its own records.
function readTabId(): string {
  try {
    const stored = sessionStorage.getItem(TAB_ID_KEY);
    if (stored) return stored;
    const id = randomUUID();
    sessionStorage.setItem(TAB_ID_KEY, id);
    return id;
  } catch {
    return randomUUID();
  }
}

const tabId = readTabId();
let tabScope: UploadScope | null = null;

export function uploadTabId(): string {
  return tabId;
}

export function getUploadScope(): UploadScope | null {
  return tabScope;
}

export function setUploadScope(scope: UploadScope | null): void {
  tabScope = scope;
}

export function sameUploadScope(
  owner: { userId?: string; organizationId?: string },
  scope: UploadScope,
): boolean {
  return (
    Boolean(owner.userId) &&
    owner.userId === scope.userId &&
    owner.organizationId === scope.organizationId
  );
}
