/** Module-level fan-out for CONTENT_ACCESS_CHANGED stream events, so any page can refetch when its accessible-content set shifts (shared with the user, or content became/ceased OPEN_TO_ORG). */

import { ContentType } from "@uniffy/proto/common/v1/common_pb";

export type ContentAccessAction =
  | "granted"
  | "revoked"
  | "access_mode_changed"
  | "views_changed"
  | "tasks_changed";

export interface ContentAccessChange {
  contentType: ContentType;
  /** Empty when access may have moved for any item of the type. */
  contentId: string;
  action: ContentAccessAction;
}

/** Whether access moved, and not only what a project someone can open contains. */
export function movesAccess(action: ContentAccessAction): boolean {
  return action !== "views_changed" && action !== "tasks_changed";
}

export function contentAccessUrn(change: ContentAccessChange): string | null {
  const typeName = ContentType[change.contentType];
  if (!typeName || change.contentType === ContentType.UNSPECIFIED) return null;
  return `urn:uniffy:content:${typeName}:${change.contentId}`;
}

type Listener = (change: ContentAccessChange) => void;

const listeners = new Set<Listener>();

export function onContentAccessChanged(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function emitContentAccessChanged(change: ContentAccessChange): void {
  listeners.forEach((listener) => listener(change));
}

/**
 * Access may have moved for any note, file, folder or project, so the change names none. Calendars
 * reload on the empty hint of `emitContentChanged`, agents in their store.
 */
export function emitContentAccessUnknown(): void {
  for (const contentType of [ContentType.NOTE, ContentType.FILE, ContentType.PROJECT]) {
    emitContentAccessChanged({ contentType, contentId: "", action: "access_mode_changed" });
  }
}
