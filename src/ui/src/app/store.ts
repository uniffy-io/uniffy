import { configureStore, combineReducers } from "@reduxjs/toolkit";
import {
  persistStore,
  persistReducer,
  FLUSH,
  REHYDRATE,
  PAUSE,
  PERSIST,
  PURGE,
  REGISTER,
  createMigrate,
  createTransform,
} from "redux-persist";
import type { PersistedState, MigrationManifest } from "redux-persist";
import { credentialSafeStorage } from "@/features/auth/store/credentialStorage";
import { credentialMiddleware } from "@/features/auth/store/credentialMiddleware";
import { authReducer } from "@/features/auth/store/authSlice";
import { organizationsReducer } from "@/features/auth/store/organizationsSlice";
import { invitationsReducer } from "@/features/auth/store/invitationsSlice";
import { onboardingReducer } from "@/features/onboarding/store/onboardingSlice";
import { setPreferredTimeZone } from "@/shared/utils/timezone";
import { setPreferredWeekStart } from "@/shared/utils/weekStart";
import type { AuthState } from "@/features/auth/store/authSlice";
import { bookmarksReducer } from "@/features/bookmarks/store/bookmarksSlice";
import { libraryGraphReducer } from "@/features/library/store/graphSlice";
import { themeReducer } from "@/config/theme/themeSlice";
import { notesReducer } from "@/features/notes/store/notesSlice";
import { notesTreeReducer } from "@/features/notes/store/notesTreeSlice";
import { editorReducer } from "@/features/notes/store/editorSlice";
import { settingsReducer } from "@/features/settings/store/settingsSlice";
import { permissionsReducer } from "@/features/permissions/store/permissionsSlice";
import { accessRequestsReducer } from "@/features/permissions/store/accessRequestsSlice";
import { adminReducer } from "@/features/admin/store/adminSlice";
import { directoryLookupReducer } from "@/features/admin/store/directoryLookupSlice";
import { groupListsReducer } from "@/features/admin/store/groupListsSlice";
import { agentsGovernanceReducer } from "@/features/admin/store/agentsGovernanceSlice";
import { agentRuntimeSettingsReducer } from "@/features/admin/store/agentRuntimeSettingsSlice";
import { setStoreRef } from "@/app/storeRef";
import { retainedCalendarUi, retainedChatUi, withSessionScope } from "@/app/sessionScope";
import { sessionScopeMiddleware } from "@/app/sessionScopeMiddleware";
import { calendarReducer, calendarUiReducer } from "@/features/calendar/store";
import { calendarConnectionsReducer } from "@/features/calendar/store/calendarConnectionsSlice";
import { zenModeReducer } from "@/app/zenModeSlice";
import { filesReducer } from "@/features/files/store/filesSlice";
import { filesFilterMiddleware } from "@/features/files/store/filesFilterMiddleware";
import { filesTreeReducer } from "@/features/files/store/filesTreeSlice";
import { uploadReducer } from "@/features/files/store/uploadSlice";
import { openUploadDatabase } from "@/features/files/upload/uploadStore";
import { savedFiltersReducer } from "@/features/files/store/savedFiltersSlice";
import { viewerReducer } from "@/features/files/store/viewerSlice";
import { trashReducer } from "@/features/files/store/trashSlice";
import { imageEditorReducer } from "@/features/files/store/imageEditorSlice";
import { notificationsReducer } from "@/features/notifications/store/notificationsSlice";
import { dashboardReducer } from "@/features/dashboard/store/dashboardSlice";
import { notificationsPageReducer } from "@/features/notifications/store/notificationsPageSlice";
import { sessionsReducer } from "@/features/settings/store/sessionsSlice";
import { commentsReducer } from "@/features/comments/store/commentsSlice";
import { projectsReducer } from "@/features/projects/store/projectsSlice";
import { projectsUiReducer } from "@/features/projects/store/projectsUiSlice";
import { projectsUiTransform } from "@/features/projects/store/projectsUiPersist";
import { viewDraftsMiddleware } from "@/features/projects/store/viewDraftsMiddleware";
import { agentsUiReducer } from "@/features/agents/store/agentsUiSlice";
import { agentsReducer } from "@/features/agents/store/agentsSlice";
import { agentSessionsReducer } from "@/features/agents/store/agentSessionsSlice";
import { agentMessagesReducer } from "@/features/agents/store/agentMessagesSlice";
import { agentSkillsReducer } from "@/features/agents/store/agentSkillsSlice";
import { agentRulesReducer } from "@/features/agents/store/agentRulesSlice";
import { agentTemplatesReducer } from "@/features/agents/store/agentTemplatesSlice";
import { agentToolsReducer } from "@/features/agents/store/agentToolsSlice";
import { agentRunnableSkillsReducer } from "@/features/agents/store/agentRunnableSkillsSlice";
import { agentSkillDraftsReducer } from "@/features/agents/store/agentSkillDraftsSlice";
import { agentSkillVersionsReducer } from "@/features/agents/store/agentSkillVersionsSlice";
import { agentSkillMetricsReducer } from "@/features/agents/store/agentSkillMetricsSlice";
import { agentProvidersReducer } from "@/features/agents/store/agentProvidersSlice";
import { agentUsageReducer } from "@/features/agents/store/agentUsageSlice";
import { agentCronReducer } from "@/features/agents/store/agentCronSlice";
import { agentMemoriesReducer } from "@/features/agents/store/agentMemoriesSlice";
import { integrationsReducer } from "@/features/integrations/store/integrationsSlice";
import { errorToastMiddleware } from "@/app/errorToastMiddleware";
import { contentAccessMiddleware } from "@/app/contentAccessMiddleware";
import { presenceReducer } from "@/features/presence/store/presenceSlice";
import { sprintsReducer } from "@/features/projects/store/sprintsSlice";
import { timeReducer } from "@/features/projects/store/timeSlice";
import { roomsReducer } from "@/features/rooms/store/roomsSlice";
import { chatChannelsReducer } from "@/features/chat/store/chatChannelsSlice";
import { chatMessagesReducer } from "@/features/chat/store/chatMessagesSlice";
import { chatThreadsReducer } from "@/features/chat/store/chatThreadsSlice";
import { chatUiReducer } from "@/features/chat/store/chatUiSlice";
import { chatDraftsReducer } from "@/features/chat/store/chatDraftsSlice";
import { tagsReducer } from "@/features/tags/store/tagsSlice";
import { peopleReducer } from "@/features/people/store/peopleSlice";
import { recordingReducer } from "@/features/recording/store/recordingSlice";
import { callHistoryReducer } from "@/features/calls/store/callHistorySlice";
import { callsReducer } from "@/features/calls/store/callsSlice";
import { callPreferencesReducer } from "@/features/calls/store/callPreferencesSlice";
import { billingReducer } from "@/features/billing/store/billingSlice";

/** Access tokens live in memory only to reduce XSS surface; refresh token recovers them on reload. */
const authSecurityTransform = createTransform(
  (inboundState: AuthState) => ({
    ...inboundState,
    accessToken: null,
  }),
  (outboundState: AuthState) => ({
    ...outboundState,
    accessToken: null,
    isAuthenticated: false,
  }),
  { whitelist: ["auth"] },
);

/*
 * persist:root is one blob every tab reloads from, whatever organization the tab lands in, so
 * chat and calendar keep layout only. Reply and edit text, event prefills and open dialogs stay
 * in the tab that made them.
 */
const chatUiTransform = createTransform(retainedChatUi, retainedChatUi, {
  whitelist: ["chatUi"],
});

const calendarUiTransform = createTransform(retainedCalendarUi, retainedCalendarUi, {
  whitelist: ["calendarUi"],
});

/** Keys older clients wrote beside the redux store; the version 5 migration deletes them. */
const LEGACY_PROJECTS_STORAGE_PREFIXES = [
  "uniffy-projects-column-widths",
  "uniffy-projects-hidden-columns",
  "projects:table:outline-expanded:",
  "projects:board:lane-collapse:",
];

/** Entries that live in the sealed stores. */
const MOVED_KEY_PREFIXES = [
  "uniffy:recent-items:",
  "uniffy:time:recent-picks:",
  "uniffy-files-view:filter:",
];

function removeStoredKeys(prefixes: readonly string[]): void {
  try {
    const stale: string[] = [];
    for (let index = 0; index < localStorage.length; index++) {
      const key = localStorage.key(index);
      if (key && prefixes.some((prefix) => key.startsWith(prefix))) stale.push(key);
    }
    for (const key of stale) localStorage.removeItem(key);
  } catch {
    // Storage can be unavailable (private mode); nothing was stored then.
  }
}

// On every start rather than in a migration: a tab still running an older client can write one
// after this browser migrated, and a browser without a persisted store never migrates.
removeStoredKeys(MOVED_KEY_PREFIXES);
// Opening it upgrades it, and only a start does so where no storage key ever arrives.
void openUploadDatabase();

/** Force `idle` on rehydrate - MediaRecorder/MediaStream can't survive a reload. Picker prefs persist. */
const recordingTransform = createTransform(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  (inboundState: any) => inboundState,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  (outboundState: any) => ({
    ...outboundState,
    state: "idle",
    network: "online",
    auth: "ok",
    uploadId: null,
    startedAt: null,
    pausedDurationMs: 0,
    pausedAt: null,
    bytesQueued: 0,
    bytesUploaded: 0,
    lastFileId: null,
    error: null,
    firstUseModalOpen: false,
  }),
  { whitelist: ["recording"] },
);

/** Keep layout prefs and the last-visited section; drop search and any stale keys. */
const agentsUiTransform = createTransform(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  (inboundState: any) => inboundState,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  (outboundState: any) => ({
    lastSection: outboundState.lastSection ?? "agents",
    sidebarCollapsed: outboundState.sidebarCollapsed ?? false,
    sidebarSearch: "",
  }),
  { whitelist: ["agentsUi"] },
);

const rootReducer = combineReducers({
  auth: authReducer,
  organizations: organizationsReducer,
  invitations: invitationsReducer,
  onboarding: onboardingReducer,
  bookmarks: bookmarksReducer,
  libraryGraph: libraryGraphReducer,
  theme: themeReducer,
  notes: notesReducer,
  notesTree: notesTreeReducer,
  editor: editorReducer,
  settings: settingsReducer,
  permissions: permissionsReducer,
  accessRequests: accessRequestsReducer,
  admin: adminReducer,
  directoryLookup: directoryLookupReducer,
  groupLists: groupListsReducer,
  agentsGovernance: agentsGovernanceReducer,
  agentRuntimeSettings: agentRuntimeSettingsReducer,
  calendar: calendarReducer,
  calendarUi: calendarUiReducer,
  calendarConnections: calendarConnectionsReducer,
  projects: projectsReducer,
  projectsUi: projectsUiReducer,
  agentsUi: agentsUiReducer,
  agents: agentsReducer,
  agentSessions: agentSessionsReducer,
  agentMessages: agentMessagesReducer,
  agentSkills: agentSkillsReducer,
  agentRules: agentRulesReducer,
  agentTemplates: agentTemplatesReducer,
  agentTools: agentToolsReducer,
  agentRunnableSkills: agentRunnableSkillsReducer,
  agentSkillDrafts: agentSkillDraftsReducer,
  agentSkillVersions: agentSkillVersionsReducer,
  agentSkillMetrics: agentSkillMetricsReducer,
  agentProviders: agentProvidersReducer,
  agentUsage: agentUsageReducer,
  agentCron: agentCronReducer,
  agentMemories: agentMemoriesReducer,
  integrations: integrationsReducer,
  sprints: sprintsReducer,
  time: timeReducer,
  rooms: roomsReducer,
  zenMode: zenModeReducer,
  files: filesReducer,
  filesTree: filesTreeReducer,
  upload: uploadReducer,
  savedFilters: savedFiltersReducer,
  fileViewer: viewerReducer,
  trash: trashReducer,
  imageEditor: imageEditorReducer,
  notifications: notificationsReducer,
  dashboard: dashboardReducer,
  notificationsPage: notificationsPageReducer,
  presence: presenceReducer,
  sessions: sessionsReducer,
  comments: commentsReducer,
  chatChannels: chatChannelsReducer,
  chatMessages: chatMessagesReducer,
  chatThreads: chatThreadsReducer,
  chatUi: chatUiReducer,
  chatDrafts: chatDraftsReducer,
  tags: tagsReducer,
  people: peopleReducer,
  recording: recordingReducer,
  calls: callsReducer,
  callHistory: callHistoryReducer,
  callPreferences: callPreferencesReducer,
  billing: billingReducer,
});

const migrations: MigrationManifest = {
  2: (state: PersistedState) => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const s = state as any;
    if (s?.theme?.currentTheme && !s.theme.themeMode) {
      const oldTheme = s.theme.currentTheme;
      let newMode: "system" | "light" | "dark" = "system";
      if (oldTheme === "dark") {
        newMode = "dark";
      } else if (oldTheme === "default" || oldTheme === "light") {
        newMode = "light";
      }
      return {
        ...s,
        theme: {
          ...s.theme,
          themeMode: newMode,
          currentTheme: undefined,
        },
      };
    }
    return state;
  },
  3: (state: PersistedState) => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const s = state as any;
    if (s?.auth) {
      return {
        ...s,
        auth: {
          ...s.auth,
          accessToken: null,
          isAuthenticated: false,
        },
      };
    }
    return state;
  },
  4: (state: PersistedState) => {
    // Slices are reconciled wholesale, so a key added to chatUi after a session
    // was persisted arrives undefined; the archived section starts closed.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const s = state as any;
    if (s?.chatUi && s.chatUi.archivedSectionCollapsed === undefined) {
      return {
        ...s,
        chatUi: {
          ...s.chatUi,
          archivedSectionCollapsed: true,
        },
      };
    }
    return state;
  },
  5: (state: PersistedState) => {
    removeStoredKeys(LEGACY_PROJECTS_STORAGE_PREFIXES);
    return state;
  },
  6: (state: PersistedState) => {
    // Recording recents named files from whichever organization recorded them; no UI read them.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const s = state as any;
    if (s?.recording && "recents" in s.recording) {
      const recording = { ...s.recording };
      delete recording.recents;
      return { ...s, recording };
    }
    return state;
  },
};

type RootReducerState = ReturnType<typeof rootReducer>;

const persistConfig: Parameters<typeof persistReducer<RootReducerState>>[0] = {
  key: "root",
  version: 7,
  storage: credentialSafeStorage,
  whitelist: [
    "auth",
    "theme",
    "editor",
    "calendarUi",
    "projectsUi",
    "agentsUi",
    "chatUi",
    "recording",
    "callPreferences",
  ],
  transforms: [
    authSecurityTransform,
    calendarUiTransform,
    chatUiTransform,
    projectsUiTransform,
    agentsUiTransform,
    recordingTransform,
  ],
  migrate: createMigrate(migrations, { debug: false }),
};

const persistedReducer = persistReducer<RootReducerState>(
  persistConfig,
  withSessionScope(rootReducer),
);

export const store = configureStore({
  reducer: persistedReducer,
  middleware: (getDefaultMiddleware) =>
    getDefaultMiddleware({
      serializableCheck: {
        ignoredActions: [FLUSH, REHYDRATE, PAUSE, PERSIST, PURGE, REGISTER],
      },
    })
      .prepend(sessionScopeMiddleware)
      .concat(
        credentialMiddleware,
        errorToastMiddleware,
        contentAccessMiddleware,
        filesFilterMiddleware,
        viewDraftsMiddleware,
      ),
});

setStoreRef(store);

// Non-React date utils read the zone and week start through their module
// getters; keep both in sync with the stored preference.
let lastPreferredTimeZone: string | null | undefined;
let lastWeekStart: string | null | undefined;
store.subscribe(() => {
  const appearance = store.getState().settings.effectiveSettings?.appearance;
  const tz = appearance?.timezone ?? null;
  if (tz !== lastPreferredTimeZone) {
    lastPreferredTimeZone = tz;
    setPreferredTimeZone(tz);
  }
  const weekStart = appearance?.weekStart ?? null;
  if (weekStart !== lastWeekStart) {
    lastWeekStart = weekStart;
    setPreferredWeekStart(weekStart);
  }
});

export const persistor = persistStore(store);

export type RootState = ReturnType<typeof persistedReducer>;
export type AppDispatch = typeof store.dispatch;
