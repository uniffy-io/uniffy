/** Reloads what the notification stream keeps current, after a gap in which events may be lost. */

import type { AppDispatch, RootState } from "@/app/store";
import { mentionedUrns } from "@/components/mention/mentionStateEmitter";
import { resolveUrnBatched } from "@/components/mention/useBatchedSubjectResolver";
import { adminApi } from "@/features/admin/api/adminApi";
import { fetchAgents } from "@/features/agents/store/agentsThunks";
import { setDomainAdminDomains } from "@/features/auth/store/authSlice";
import { invalidateFileLists } from "@/features/files/store/filesSlice";
import { fetchFilesTree } from "@/features/files/store/filesTreeSlice";
import { syncNotesAccess } from "@/features/notes/store/notesThunks";
import { refreshNotesTree } from "@/features/notes/store/notesTreeSlice";
import {
  emitContentAccessChanged,
  emitContentAccessUnknown,
} from "@/features/notifications/contentAccessEmitter";
import {
  fetchNotifications,
  fetchUnreadCount,
} from "@/features/notifications/store/notificationsSlice";
import { clearContentMembers, fetchMyAccessRequestStatuses } from "@/features/permissions";
import { refreshPresence } from "@/features/presence/store/presenceThunks";
import { clearUrnMetadataCache } from "@/features/search/utils/urnMetadataCache";
import { ContentType } from "@uniffy/proto/common/v1/common_pb";
import { AccessRequestState } from "@uniffy/proto/permissions/v1/permissions_pb";

// What the server takes in one call.
const ACCESS_STATUS_BATCH = 100;

/** Which domains the person administers in this organization, as the server sees it now. */
export const refreshDomainAdminDomains =
  (organizationId: string, userId: string) =>
  async (dispatch: AppDispatch, getState: () => RootState): Promise<void> => {
    try {
      const response = await adminApi.getUserDomainAdmins({ organizationId, userId });
      if (getState().auth.currentOrganizationId !== organizationId) return;
      dispatch(setDomainAdminDomains(Array.from(response.domains)));
    } catch {
      // Non-fatal; updates on next login.
    }
  };

/** Files and folders this tab has loaded. Without any, the Files page loads fresh ones itself. */
export const refreshLoadedFiles =
  () =>
  (dispatch: AppDispatch, getState: () => RootState): void => {
    const { files, filesTree } = getState();
    if (Object.keys(files.lists).length === 0 && Object.keys(filesTree.folders).length === 0) {
      return;
    }
    // Which lists a grant or a folder change reaches is unknown here, so each refetches its
    // first page on next use; the Files page refreshes its own now.
    dispatch(invalidateFileLists());
    void dispatch(fetchFilesTree());
  };

/** The bell also counts in a tab nobody looks at, so it does not wait for a return. */
export const recoverNotifications =
  () =>
  (dispatch: AppDispatch, getState: () => RootState): void => {
    const { notifications, panelOpen } = getState().notifications;
    // The feed carries the unread count.
    if (notifications.length > 0 || panelOpen) void dispatch(fetchNotifications());
    else void dispatch(fetchUnreadCount());
  };

/** Everything else the events carry, as far as this tab has loaded it. */
export const recoverStreamedContent =
  () =>
  (dispatch: AppDispatch, getState: () => RootState): void => {
    const state = getState();
    const organizationId = state.auth.currentOrganizationId;
    const userId = state.auth.user?.id;
    if (!organizationId || !userId) return;

    void dispatch(refreshDomainAdminDomains(organizationId, userId));
    void dispatch(refreshPresence());

    for (const key of Object.keys(state.permissions.byContent)) {
      const [contentType, contentId] = key.split(":");
      dispatch(clearContentMembers({ contentType: Number(contentType), contentId }));
    }
    const waiting = Object.values(state.accessRequests.byUrn)
      .filter((request) => request.state === AccessRequestState.PENDING)
      .map((request) => request.requestedUrn);
    for (let start = 0; start < waiting.length; start += ACCESS_STATUS_BATCH) {
      const requestedUrns = waiting.slice(start, start + ACCESS_STATUS_BATCH);
      void dispatch(fetchMyAccessRequestStatuses({ requestedUrns }));
    }

    if (state.notesTree.viewerId) dispatch(refreshNotesTree());
    const openNoteId = state.notes.currentNoteId;
    if (openNoteId && state.notes.notes[openNoteId]) void dispatch(syncNotesAccess([openNoteId]));

    dispatch(refreshLoadedFiles());
    if (Object.keys(state.agents.agents).length > 0) void dispatch(fetchAgents());

    emitContentAccessUnknown();
    const openProjectId = state.projects.currentProjectId;
    if (openProjectId) {
      emitContentAccessChanged({
        contentType: ContentType.PROJECT,
        contentId: openProjectId,
        action: "views_changed",
      });
    }

    clearUrnMetadataCache();
    // Chips keep what they show until the answer replaces it.
    for (const urn of mentionedUrns()) void resolveUrnBatched(urn, organizationId, { force: true });
  };
