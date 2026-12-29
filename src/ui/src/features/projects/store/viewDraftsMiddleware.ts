/**
 * Unsaved view drafts outlive a reload. A draft can hold filter values and search text, so the
 * device keeps it sealed under the organization it was made in.
 */

import type { Middleware } from "@reduxjs/toolkit";
import type { AuthState } from "@/features/auth/store/authSlice";
import type { ProjectsState } from "@/features/projects/store/projectsSlice";
import {
  takeStoredViewDrafts,
  VIEW_DEFINITION_FIELDS,
  type ViewDefinitionField,
} from "@/features/projects/store/projectsUiPersist";
import { forgetViewDrafts, restoreViewDrafts } from "@/features/projects/store/projectsUiSlice";
import type { ProjectsUiState, ViewDrafts } from "@/features/projects/types/ui";
import type { ViewDefinition } from "@/features/projects/types/views";
import {
  followSealedValues,
  sealedScopeKey,
  updateSealedValue,
  type SealedScope,
} from "@/shared/crypto/sealedValues";

const NAME = "view-drafts";

interface DraftsState {
  auth: AuthState;
  projects?: Pick<ProjectsState, "projects">;
  projectsUi: ProjectsUiState;
}

/** By project and view, the fields of the draft that changed here. */
type ViewChanges = Map<string, Map<string, Set<ViewDefinitionField>>>;

interface HeldDrafts {
  scope: SealedScope;
  /** Projects of this organization that had a draft in this tab. */
  projects: Set<string>;
  /** Drafts the device does not have yet, or not as they are here. */
  unsaved: ViewChanges;
  /** The drafts on the device joined the store; that happens once, as on a reload. */
  restored: boolean;
}

function addChange(
  changes: ViewChanges,
  projectId: string,
  viewId: string,
  fields: Iterable<ViewDefinitionField>,
): void {
  const views = changes.get(projectId) ?? new Map<string, Set<ViewDefinitionField>>();
  views.set(viewId, new Set([...(views.get(viewId) ?? []), ...fields]));
  changes.set(projectId, views);
}

function moveChanges(from: ViewChanges, to: ViewChanges): void {
  for (const [projectId, views] of from) {
    for (const [viewId, fields] of views) addChange(to, projectId, viewId, fields);
  }
  from.clear();
}

function changesBetween(before: DraftsState, after: DraftsState): ViewChanges {
  const changes: ViewChanges = new Map();
  const drafts = { was: before.projectsUi.viewDrafts, is: after.projectsUi.viewDrafts };
  for (const projectId of Object.keys({ ...drafts.was, ...drafts.is })) {
    const was = drafts.was[projectId];
    const is = drafts.is[projectId];
    if (was === is) continue;
    for (const viewId of Object.keys({ ...was, ...is })) {
      const draft = is?.[viewId];
      if (was?.[viewId] === draft) continue;
      const shown = was?.[viewId] ?? savedDefinition(before, projectId, viewId);
      const fields =
        draft && shown
          ? VIEW_DEFINITION_FIELDS.filter((field) => draft[field] !== shown[field])
          : VIEW_DEFINITION_FIELDS;
      addChange(changes, projectId, viewId, fields);
    }
  }
  return changes;
}

function savedDefinition(
  { projects }: DraftsState,
  projectId: string,
  viewId: string,
): ViewDefinition | undefined {
  return projects?.projects[projectId]?.views?.find(({ id }) => id === viewId)?.definition;
}

/** `drafts` with every changed view as `source` has it, or without it where it has none. */
function withViews(drafts: ViewDrafts, changes: ViewChanges, source: ViewDrafts): ViewDrafts {
  const next = { ...drafts };
  for (const [projectId, views] of changes) {
    const project = { ...next[projectId] };
    for (const viewId of views.keys()) {
      const draft = source[projectId]?.[viewId];
      if (draft) project[viewId] = draft;
      else delete project[viewId];
    }
    if (Object.keys(project).length > 0) next[projectId] = project;
    else delete next[projectId];
  }
  return next;
}

/**
 * What the drafts read back from the device add to those in the tab. A view the user changed before
 * they arrived showed its saved definition, so only the fields changed there replace stored ones.
 */
function joining(stored: ViewDrafts, changes: ViewChanges, drafts: ViewDrafts): ViewDrafts {
  const joined: ViewDrafts = {};
  for (const [projectId, views] of Object.entries(stored)) {
    for (const [viewId, draft] of Object.entries(views)) {
      const mine = drafts[projectId]?.[viewId];
      const fields = changes.get(projectId)?.get(viewId);
      // Dropped here meanwhile, or in the tab since before this organization was entered.
      if (Boolean(mine) !== Boolean(fields)) continue;
      const changed = Object.fromEntries(
        [...(fields ?? [])].map((field) => [field, mine?.[field]]),
      );
      joined[projectId] = { ...joined[projectId], [viewId]: { ...draft, ...changed } };
    }
  }
  return joined;
}

const isEmpty = (drafts: ViewDrafts) => Object.keys(drafts).length === 0;

function scopeOf({ user, currentOrganizationId }: AuthState): SealedScope | null {
  return user && currentOrganizationId
    ? { userId: user.id, organizationId: currentOrganizationId }
    : null;
}

export const viewDraftsMiddleware: Middleware<object, DraftsState> = ({ dispatch, getState }) => {
  const organizations = new Map<string, HeldDrafts>();
  let persisted = takeStoredViewDrafts();
  const drafts = () => getState().projectsUi.viewDrafts;

  const isHeld = (held: HeldDrafts) => organizations.get(sealedScopeKey(held.scope)) === held;

  function noteChanges(held: HeldDrafts, changes: ViewChanges): void {
    for (const projectId of changes.keys()) held.projects.add(projectId);
    moveChanges(changes, held.unsaved);
  }

  async function restore(held: HeldDrafts): Promise<void> {
    const stored = await updateSealedValue<ViewDrafts>(NAME, held.scope, (current) => current);
    if (stored === undefined || held.restored || !isHeld(held)) return;
    held.restored = true;
    const joined = joining(stored ?? {}, held.unsaved, drafts());
    if (isEmpty(joined)) return;
    for (const projectId of Object.keys(joined)) held.projects.add(projectId);
    dispatch(restoreViewDrafts(joined));
  }

  async function store(held: HeldDrafts): Promise<void> {
    if (held.unsaved.size === 0) return;
    const written: ViewChanges = new Map();
    const stored = await updateSealedValue<ViewDrafts>(NAME, held.scope, (current) => {
      if (isHeld(held)) moveChanges(held.unsaved, written);
      if (written.size === 0) return current;
      const next = withViews(current ?? {}, written, drafts());
      return isEmpty(next) ? null : next;
    });
    if (stored === undefined) moveChanges(written, held.unsaved);
  }

  /** The drafts on the device join first, so what is stored after them builds on them. */
  async function sync(held: HeldDrafts): Promise<void> {
    if (!held.restored) await restore(held);
    if (held.restored) await store(held);
  }

  function enter(scope: SealedScope): HeldDrafts {
    const key = sealedScopeKey(scope);
    const known = organizations.get(key);
    if (known) return known;
    const held: HeldDrafts = {
      scope,
      projects: new Set(),
      unsaved: new Map(),
      restored: false,
    };
    organizations.set(key, held);
    if (persisted?.userId === scope.userId) {
      const carried: ViewChanges = new Map();
      for (const [projectId, views] of Object.entries(persisted.drafts)) {
        // No field changed here, so a sealed draft of the same view stays as it is.
        for (const viewId of Object.keys(views)) addChange(carried, projectId, viewId, []);
      }
      dispatch(restoreViewDrafts(persisted.drafts));
      noteChanges(held, carried);
      persisted = null;
    }
    void sync(held);
    return held;
  }

  followSealedValues({
    onKey: () => {
      for (const held of organizations.values()) void sync(held);
    },
    // Unsaved work has no copy on the server, so every draft goes back at once.
    onWipe: (covers) => {
      for (const held of organizations.values()) {
        if (!covers(held.scope)) continue;
        for (const projectId of held.projects) {
          for (const viewId of Object.keys(drafts()[projectId] ?? {})) {
            addChange(held.unsaved, projectId, viewId, VIEW_DEFINITION_FIELDS);
          }
        }
        void sync(held);
      }
    },
    onForget: (covers) => {
      for (const [key, held] of [...organizations]) {
        if (!covers(held.scope)) continue;
        organizations.delete(key);
        if (held.projects.size > 0) dispatch(forgetViewDrafts([...held.projects]));
      }
    },
  });

  return (next) => (action) => {
    const before = getState();
    const result = next(action);
    const after = getState();
    if (before.auth === after.auth && before.projectsUi.viewDrafts === after.projectsUi.viewDrafts)
      return result;

    if (restoreViewDrafts.match(action) || forgetViewDrafts.match(action)) return result;

    // Signing out empties the store, which must not read as the user dropping every draft.
    if (!after.auth.user) organizations.clear();
    const scope = scopeOf(after.auth);
    if (!scope) return result;
    const held = enter(scope);
    const changes = changesBetween(before, after);
    if (changes.size > 0) {
      noteChanges(held, changes);
      void sync(held);
    }
    return result;
  };
};
