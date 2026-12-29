import { createTransform } from "redux-persist";
import { readStoredAuth } from "@/features/auth/store/credentialStorage";
import {
  initialProjectsUiState,
  type ProjectsUiState,
  type ViewDrafts,
} from "@/features/projects/types/ui";
import type { ViewDefinition } from "@/features/projects/types/views";
import { emptyDefinition } from "@/features/projects/utils/viewDraft";

/**
 * Layout prefs and open views survive a reload; everything else starts fresh. View drafts go
 * through `viewDraftsMiddleware` instead.
 */
const PERSISTED_KEYS = [
  "activeViewIds",
  "timeReportStates",
  "viewTabOrder",
  "outlineExpanded",
  "columnWidths",
  "isSidebarOpen",
  "sidebarWidth",
] as const satisfies readonly (keyof ProjectsUiState)[];

/** Project ids keep personal view preferences and drafts separate across organization switches. */
export function retainProjectsUi(state: ProjectsUiState): ProjectsUiState {
  return { ...rehydrateProjectsUi(state), viewDrafts: state.viewDrafts };
}

export function persistedProjectsUi(state: unknown): Partial<ProjectsUiState> {
  const source = (state ?? {}) as Record<string, unknown>;
  return Object.fromEntries(
    PERSISTED_KEYS.filter((key) => source[key] !== undefined).map((key) => [key, source[key]]),
  ) as Partial<ProjectsUiState>;
}

export function rehydrateProjectsUi(state: unknown): ProjectsUiState {
  return { ...initialProjectsUiState, ...persistedProjectsUi(state) };
}

export const projectsUiTransform = createTransform(persistedProjectsUi, rehydrateProjectsUi, {
  whitelist: ["projectsUi"],
});

const PERSISTED_ROOT_KEY = "persist:root";

export type ViewDefinitionField = keyof ViewDefinition;
export const VIEW_DEFINITION_FIELDS = Object.keys(
  emptyDefinition("table"),
) as ViewDefinitionField[];

/** Only whole definitions, and of those only the fields a definition has. */
function readableDrafts(stored: unknown): ViewDrafts {
  const drafts: ViewDrafts = {};
  for (const [projectId, views] of Object.entries((stored ?? {}) as ViewDrafts)) {
    for (const [viewId, draft] of Object.entries(views ?? {})) {
      if (VIEW_DEFINITION_FIELDS.some((field) => draft?.[field] === undefined)) continue;
      const definition = Object.fromEntries(
        VIEW_DEFINITION_FIELDS.map((field) => [field, draft[field]]),
      ) as unknown as ViewDefinition;
      drafts[projectId] = { ...drafts[projectId], [viewId]: definition };
    }
  }
  return drafts;
}

/**
 * Takes unsaved view drafts out of the persisted blob, whoever is signed in, and hands them over
 * with the user who made them.
 */
export function takeStoredViewDrafts(): { userId: string; drafts: ViewDrafts } | null {
  try {
    const blob = localStorage.getItem(PERSISTED_ROOT_KEY);
    if (!blob?.includes("viewDrafts")) return null;
    try {
      const root = JSON.parse(blob) as Record<string, string>;
      const { viewDrafts, ...layout } = JSON.parse(root.projectsUi) as Record<string, unknown>;
      root.projectsUi = JSON.stringify(layout);
      localStorage.setItem(PERSISTED_ROOT_KEY, JSON.stringify(root));
      const userId = readStoredAuth()?.user?.id;
      return userId ? { userId, drafts: readableDrafts(viewDrafts) } : null;
    } catch {
      // Nothing can read this blob again, so nothing would ever take the drafts out of it.
      localStorage.removeItem(PERSISTED_ROOT_KEY);
    }
  } catch {
    // Storage can be unavailable (private mode); nothing was stored then.
  }
  return null;
}
