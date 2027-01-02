---
paths:
  - "src/ui/**/*.ts"
  - "src/ui/**/*.tsx"
  - "src/ui/**/*.css"
  - "src/proto/gen/typescript/**/*.ts"
---

# Frontend Patterns

Rules and conventions for the React app (`src/ui/`). Domain invariants live in their own rule files (`mentions.md`, `files-domain.md`, `chat-domain.md`, `calls-domain.md`, `notes-realtime.md`) - this file does not duplicate them.

## Layout

```
src/ui/src/
├── app/           # Redux store, hooks, zen mode state
├── components/    # Shared UI primitives (ui/, subject/, mention/, feedback/, ...)
├── config/        # API setup, theme system, error messages
├── features/      # Domain modules (auth, notes, files, chat, calendar, ...)
├── shared/        # Shared hooks, utils, layouts, assets
└── workers/       # Web-worker utilities (media range parsing)
```

Routes live in `src/ui/src/App.tsx`. Generated proto code is the `@uniffy/proto` workspace package (`src/proto/gen/typescript/`); import `@uniffy/proto/{service}/v1/{service}_pb` / `_connect`.

## Feature module shape

Each feature is self-contained in `src/ui/src/features/{feature}/`:

```
features/{feature}/
├── api/{feature}Api.ts      # ConnectRPC client wrapper (createClient(Service, transport))
├── components/              # Grouped in subdirectories
├── hooks/                   # Wrap store interactions for components
├── pages/{Feature}Page.tsx  # Route-level page
├── store/                   # {feature}Slice.ts + {feature}Thunks.ts (register in app/store.ts)
└── index.ts                 # Public exports
```

- Components never call the API directly - always through store/hooks.
- Thunks handle API calls; slices handle state.
- **Named exports only.** `export default` makes refactors and auto-imports unpredictable (also applies to reducers: `export const myFeatureReducer = slice.reducer`).

## Imports

Absolute `@/` imports (maps to `src/`); relative imports rot on file moves. Common paths: `@/app/hooks`, `@/shared/utils/cn`, `@/shared/utils/urn`, `@/components/ui/*`, `@/config/theme/*`, `@uniffy/proto/*`.

## React hooks footguns (lint-enforced)

The linter is oxlint (`.oxlintrc.json` + the shared custom plugin `lint/uniffy-oxlint-plugin.mjs` at the repo root). Its experimental `react/react-compiler` rule carries the React Compiler diagnostics below at warn level - treat those warnings as real findings, not noise.

- **No synchronous setState in useEffect** (the `EffectSetState` diagnostic). One-time reads -> `useState` initializer; derived values -> `useMemo`. The legitimate exception is resetting local state when a prop like an id changes - add an `eslint-disable`-style suppression comment (oxlint honors them) with an explanation.
- **No ref reads during render.** Track dimensions in state via `ResizeObserver` in an effect; refs are reliable only in effects and event handlers.

## Responsive design

Three tiers, every page and component:

| Tier | Breakpoint | Expectation |
|---|---|---|
| Desktop | `lg`+ (1024px+) | First-class: full features, resizable panels, hover |
| Tablet | `md` (768-1024px) | Polished: sidebars as drawers/collapsible, touch targets |
| Mobile | <`md` | Functional fallback (native app exists): stacked layouts, bottom sheets |

- `useBreakpoint()` (`@/shared/hooks/useBreakpoint`) for JS-level structure changes; Tailwind `sm:`/`md:`/`lg:` for styling.
- Fixed-height layouts use `h-dvh`/`100dvh`, not `h-screen`/`100vh` (mobile browser chrome).
- Touch targets >= 44x44px; hover-only actions get an always-visible mobile variant (`md:opacity-0 md:group-hover:opacity-100`).
- Modals: always `Modal` + `ModalHeader` / `ModalBody` / `ModalFooter` from `@/components/ui/modal` (see "Dialogs" below); the shell already handles `w-[calc(100vw-2rem)] max-w-{size}` and the slide-up from bottom on mobile. Dropdowns become bottom sheets on mobile.
- Tables hide secondary columns with `hidden md:table-cell`.
- Test at 375px, 768px, 1024px.

## Theme system

Use theme variables, never hardcoded colors - this keeps dark/light parity automatic and respects user accents:

| Purpose | Classes |
|---|---|
| Primary accent | `bg-primary text-primary-foreground` |
| Top header, primary sidebar | `bg-nav` |
| App frame (side panels) | `bg-background text-foreground` |
| Content sheet, dialogs, drawers | `bg-surface` (dialogs, drawers, and menus separate by the float shadow, not by a CSS border; `bg-popover` equals `bg-surface` in dark and is one step lighter in light) |
| Raised blocks on the sheet | `bg-card text-card-foreground` |
| Subtle/muted | `bg-muted text-muted-foreground`; third text tier `text-subtle-foreground` for timestamps, placeholders, helper copy |
| Form controls (`Input`, `Textarea`, `Select`, `MultiSelect`, `TimezoneSelect`, `DatePicker`, `Checkbox`, native `<select>`, pickers) | `bg-input border-border`, hover `border-border-strong`, focus `focus-ring`; the open menu is `bg-popover` |

The surface ladder runs darkest to lightest in dark mode: nav, background, surface, card. The palettes live in `index.css` (`:root` / `.dark`); `ThemeProvider` writes only four inline vars on the root element - the user accent (`--primary`, `--ring`, and the contrast-picked `--primary-foreground`) and the user font (`--font-sans`).

Exception - status colors use explicit pairs: success `bg-green-100 text-green-800 dark:bg-green-900/30 dark:text-green-400`, same shape for red/yellow.

**Borders are translucent** (white alpha in dark, black alpha in light) so one token reads correctly on every rung of the ladder. Three tiers: `border-border` for resting edges of blocks inside a surface (cards, inputs, chips, rows), `border-border-strong` for hover, focus, and open states AND for the seams between chrome regions (app header bottom, sidebar rail edge, pane headers such as the channel, calendar, project, and editor headers), `border-border/60` for dividers inside a block. Icon boxes that sit on `bg-nav` (the top header nav, bell, calendar, record, avatar) rest on `border-border-nav`, one notch above strong, since the nav tone is the darkest rung and swallows the other tiers; they hover to `border-primary/30`, the same edge as their open state. Never `border-foreground/N` or `border-muted-foreground/N` for a neutral edge; those are brighter than the token and break the hierarchy.

**Form controls share one shell.** `bg-input` is the single fill for every control (the app-frame tone in dark so fields read as wells, white in light), `border-border` the resting edge, `border-border-strong` on hover and while a menu is open. `controlShellClass` (`@/components/ui/input`) carries exactly that; `Input` and `Textarea` (`@/components/ui/textarea`) are the primitives and take size overrides through `className` (`h-7 px-1.5 text-xs` for inline rename fields, `pl-9` for a search icon). A raw `<input>` or `<textarea>` appears only bare (`bg-transparent`, no border) inside a composer or inside a wrapper box that carries `controlShellClass` + `focus-ring-within`. Placeholders are `text-subtle-foreground`. Never hand-roll `border-input`, `focus:ring-*`, or `focus:border-primary` on a control, and never use `bg-background` / `bg-card` / `bg-muted` as a field fill.

**Focus** has one recipe: the `focus-ring` utility (the element itself, or a visually hidden `peer` input beside it) and `focus-ring-within` (a wrapper whose descendant is focused). Both draw a soft accent outline halo and lift the border to the accent, and they stack on any box-shadow. Buttons, toggles, checkboxes, and every field use them; do not compose `ring-2 ring-ring ring-offset-*` variants by hand.

**Pane headers** (the band at the top of a content pane: projects, notifications, agents, people) are built from `@/components/ui/pane-header`: `PaneHeader` shell, `PaneHeaderBar` (`text-sm md:text-base font-medium` title, `text-xs` subtitle, `eyebrow` for a `PaneBackLink`, actions as children, `divided` when a controls row follows, `fitTitle` when controls sit right after the title, `wrap` when controls may drop to a second line), `PaneHeaderControls` for filters and switchers, `PaneIconButton` for icon-only actions. Search in a header is `SearchField size="sm"` (`@/components/ui/search-field`), exclusive toggles are `SegmentedControl` (`@/components/ui/segmented-control`). The title names the open item (a project, a skill, a week). A page the sidebar already names passes `hideTitle`, which keeps the heading for screen readers, and a band left with nothing in it goes away. `icon` is only the item's own avatar, emoji or type icon, never decoration. No hand-rolled `text-xl font-bold` page titles inside a pane.

**Sidebar destinations** are `SidebarNavRow` (`@/components/layout/SidebarNavRow`): one labelled link per page, the active one follows the route. Pages of one domain share a layout route that owns the app header, the sidebar and the zen mode height (`ProjectsShell`), so the sidebar never remounts between them.

**Settings pages** (settings, admin, platform, project settings) are built from one kit, never from hand-rolled wrappers:

| Part | Component |
|---|---|
| Column | `PageContainer` (`@/components/ui/page`): centered, one width for every page. `wide` is only for a table that shares the row with a filter rail |
| Title row | `PageHeader`: title plus the primary action. The title equals the nav label |
| Section | `PageSection`: `h2`, optional count and actions |
| Settings | `SettingGroup` + `SettingRow` (`@/components/ui/settings`). `below` takes a control that needs the full width, `stackOnMobile` a wide one |
| Save bar | `SettingsFooter`: right aligned, one primary button, owns the read-only note |
| Loading, empty | `SettingGroupSkeleton`, `EmptyCard`; tables use `TableLoading` / `TableEmpty` |
| Callout, error | `Notice` (`@/components/ui/notice`), with a Retry action when a load failed |
| Numbers | `StatGrid` + `StatTile` (`@/components/ui/stat-tile`) |
| Table pages | `TablePagination` (`@/components/ui/table-pagination`) |
| State | `StatusPill` (`@/components/ui/status-pill`) |
| Tabs | `TabStrip` (`@/components/ui/tabs`) for page state, `Tabs` for routes |
| Filter bar | `SearchField`, then `Select`s |

Copy is sentence case. No icon or intro sentence next to a page or section title, since the nav already shows both. A description states only what the label and control cannot: a consequence, a hidden limit, data loss. Units and ranges go in the label (`Pause timers after (hours)`). If a page needs a paragraph to be understood, fix the labels.

**Floating chrome** (menus, popovers, pickers, hover cards, search popups, context menus, floating toolbars) uses `popoverShellClass` from `@/components/ui/popover` (or the `Popover` div): `rounded-lg bg-popover shadow-float`. Dialogs, drawers, and slide-over panels use `dialogShellClass`: `bg-surface shadow-float-lg`. `shadow-float` / `shadow-float-lg` are the elevation tokens, a 1px ring at the strong border tier plus a wide soft drop, so a floating element carries no CSS border and no `shadow-lg` / `shadow-xl` / `shadow-2xl`. Internal dividers inside a popover stay `border-border/60`. An accent-framed floating surface (Spotlight, a focused search box) adds `ring-1 ring-primary/40` on top of the shell rather than a primary border. A list that opens from a trigger goes through `ActionMenu` or `PortalMenu`, never an inline `absolute` box: dialog bodies, drawers, tables, and cards scroll or clip and cut it off. A container that closes on an outside press must ignore targets inside `[data-select-portal]`.

**Tables** use `Table` + `TableHeader` / `TableBody` / `TableRow` / `TableHead` / `TableCell` (`@/components/ui/table`), never a hand-rolled `<table>`. The shell is the card shell (`rounded-xl shadow-edge`, `tone="surface"` on an app-frame page, `tone="card"` inside a surface block); the header band is the `table-band` utility (frame tone washed over the table tone, painted opaque), rows divide with `border-border/60` hairlines on the cells, and rows hover with the same `bg-foreground/5` wash as sidebar items. The header is sticky: it pins to the nearest scroller, so a table never sits inside an `overflow-hidden` wrapper, and a layout where the document scrolls under the app header sets `[--sticky-top:3rem]` on its root. The admin and platform layouts scroll a region below the header instead, so their scrollbar starts under it and they leave the offset at zero. `rounded={false}` when a parent draws the frame.

**Scrollbars and selection** are stylesheet-owned: thin neutral thumbs (`foreground` alpha) on every scroller and `::selection` on the accent. Do not restyle either per component.

**Resizable panes** separate with `PaneSeparator` (`@/components/ui/pane-separator`): a 1px seam with a 4px grab area that lifts to the accent on hover and drag. Never hand-roll a `Separator` from `react-resizable-panels` with a `bg-border` bar, and do not add `border-r` / `border-l` on the panels beside one; the separator is the seam. `static` gives the same line between panes that do not resize.

**Raised blocks sit one rung above what they sit on.** Section panes on an app-frame page (`bg-background`: dashboard, settings, admin, platform, project settings) are `bg-surface`; item cards on a content sheet (`bg-surface`: chat, notes, agents builder, people) are `bg-card`. `Card` takes `tone="surface" | "card"` for exactly this. Selectable option tiles use the same edge: resting `shadow-edge`, hover `shadow-edge-strong`, selected `bg-primary/5 shadow-edge-primary`, never a primary border or ring.

**Cards** use `Card` (`@/components/ui/card`) or, on elements that cannot be a div, the `shadow-edge` / `shadow-edge-strong` / `shadow-edge-primary` utilities with the tone above and no CSS border. The edge is a 1px ring in the shadow layer plus a top highlight, so cards read as raised rather than outlined. Hover and selected states ride through `className`: `transition-shadow duration-150 hover:shadow-edge-strong` for a card that opens something, `bg-primary/5 shadow-edge-primary` for the picked card in a set. Card footers step the tone down (`bg-background/60`) instead of drawing a divider.

**Dialogs:** one shell, `Modal` (`@/components/ui/modal`), composed from `ModalHeader` (title + one-line description, no icon badge, X only when the footer has no Cancel/Close), `ModalBody` (scrolls at 65dvh; `scrollable={false}` for flex-column layouts), `ModalFooter` (ghost Cancel first, primary action last). Field labels are `text-sm text-muted-foreground mb-1`, optional fields say `(optional)` inline. `ConfirmDialog` / `ReasonDialog` are the shared confirm shapes. No hand-rolled `fixed inset-0` overlays and no headlessui `Dialog`.

**URN type colors:** `@/config/theme/urnColors.ts` is the single source (`getUrnTypeHexColor` for canvas/SVG, `getUrnTypeTheme` for components, `URN_TYPE_LEGEND` for legends). New content types get their color there, nowhere else.

**Person colors:** `@/config/theme/brandGradients.ts` is the single source (`identityStops` for raw stops, `identityPaint` for solid/gradient/wash, `brandRampStops` for ordered sets). Everything that paints a person - avatar backdrop, realtime caret, canvas pointer - hashes the display name through it, so the same person reads the same everywhere. Stops stay on the Unity Violet -> Belonging Pink axis; do not add a second palette. Project task statuses default to the same axis by sort order through `statusPaint` (`@/features/projects/utils/statusPaint`): the first status sits at violet, the last at pink. A colour picked in project settings (from `STATUS_SWATCHES`, brand colours only) overrides that slot; every status surface reads `statusPaint`, never `option.color` directly. Project icons sweep the same axis in sidebar order through `useProjectGroups` (`@/features/projects/hooks/useProjectGroups`), never `project.color`.

**Icons:** `@phosphor-icons/react` for all icons.

**Logo:** `UniffyLogo` component (`@/components/ui/uniffy-logo`) or `/uniffy-symbol.png`. The mark is multi-color and theme-agnostic - never recolor or `invert()` it. Regenerate icon sizes from `assets/uniffy-symbol.png`, do not hand-edit.

## Page contract

- Every page calls `useDocumentTitle()` (`@/shared/hooks/useDocumentTitle`): `{Title} | Uniffy`, dynamic for content pages, bare `useDocumentTitle()` on home.
- An id from the URL goes through `parseUuid` (`@/shared/utils/uuid`) before it is used as a store key.
- Domain layouts respect Zen Mode (`Ctrl+\`): check `state.zenMode.isActive`, hide sidebars, use the staged height transition.
- Route pages are lazy-loaded: `lazyImport(() => import('@/features/x/pages/XPage'), 'XPage')` wrapped in `<LazyRoute>` (Suspense + ErrorBoundary). Import the page FILE, not the feature barrel - barrel imports defeat code splitting. Global chrome (modals, search, toaster, `ProtectedRoute`) stays eagerly imported. `ErrorBoundary` (`@/components/feedback`) also wraps risky sub-trees within pages.

## Shared systems (use these, do not reimplement)

- **Keyboard shortcuts** (`@/features/settings`): `useShortcutHandler(s)`, `useFormattedKeybinding`. New shortcuts are defined in 3 places: backend `domains/settings/defaults.py` (source of truth), `useKeyboardShortcuts.ts` (fallback), `KeyboardShortcutsSection.tsx` (UI).
- **Bookmarks** (`@/features/bookmarks`): `useIsBookmarked`, `useToggleBookmark`. No `is_pinned`/`is_starred` fields on content models.
- **Formatting** (`@/shared/utils/dateFormatting`, `@/shared/utils/mentionUtils`): `formatDateShort/Full/WithWeekday`, `formatProtoDate(Time)`, `formatRelativeTime`, `formatFileSize`, `formatMediaTime`, `isOverdue`, `extractMentionsFromMarkdown`. Local `formatDate`/`getInitials`/`extractMentions` copies and inline `toLocaleDateString()` calls drift - do not add them.
- **Subject components** (`@/components/subject/`): `SubjectAvatar`, `SubjectAvatarStack`, `SubjectChip`, `SubjectPicker`, `SubjectSelect` (form field for one person), `getInitials` from `subject/utils`. Covers all user/group display and selection. The store holds only the first page of members and groups, so resolve one by id with `useSubjectResolver` or `useAvatarUrl`, never by searching `state.admin.members`. A surface that lists groups or teams reads `useAccessGroups` or `useTeams` (`@/features/admin/hooks/useGroupLists`).
- **URN utilities** (`@/shared/utils/urn`): `parseUrn`, `buildUrn`, `urnToPath`, `getUrnIcon`, `getUrnTypeLabel`, `isValidUrn`. Navigation via `@/shared/utils/navigation` (`navigateTo`, `openInNewTab`). Class merging via `cn` (`@/shared/utils/cn`).
- **Attachments** (`@/features/attachments`) for linking files to content; **uploads** go through the unified engine owned by `files-domain.md`.

## Project tasks

The store holds every task of an open project and `features/projects/sync/` keeps them equal to the
server through `SyncProjectTasks` (server side in `backend.md`). Views filter, sort and group what is
held. Never load a project's tasks with `ListTasks`; it serves bounded pages for pickers and counts.

- `useProjectTaskSync(projectId)` keeps a project current while something shows it. One read per
  project runs at a time, started by opening it, a `tasks_changed` event, a stream reconnect or focus.
- Rows enter `state.projects.tasks` only through `store/taskRows.ts`. It keeps the server's row under
  every unanswered edit, so a delta never undoes an edit on screen and a refused edit falls back to
  what the server has by then. A thunk that answers with task rows joins `rowRequests` in
  `projectsSlice.ts`, which settles answers that cross on the wire.
- Until `selectTasksComplete(projectId)`, a count, a total or an empty state would be a guess. Show
  `TaskLoadStatus` or nothing. Subtask counts come from `useSubtaskProgress`, never from the row.
- Ids can come from the URL. `taskSets` is keyed by `taskSetKey`, the records beside the task map by
  `taskRecordKey`, and a task is looked up by id through `heldTask`, so no id reaches `Object.prototype`.
- `sync/taskCache.ts` is the encrypted device copy, one log per user, organization and project. Sign
  out, a lost organization and lost access delete it. Without Web Crypto (plain HTTP) nothing is
  stored and the sync runs in memory. Raise `TASK_SHAPE` when the stored shape of `Task` changes.
- A project can hold 50,000 tasks. Each merge makes the open view work through all of them, so derive
  shared data in a selector (`selectTasksForProject`, `selectTaskHierarchy`) instead of once per hook,
  and never read or write such a list item by item through an immer draft.

## Recurring events

The server keeps a series as its first event and a rule. It stores the times it gets with
`all_events` as the first event, so the start of a later day would cut off every day before it.

- Every edit of an event, in its details or by a drop on the grid, goes through `useEventCommit`. It
  asks which events are meant and sends the day the edit was made on (`seriesReach`).
- `updateEvent` takes the times of that day. `editOfSeries` (`features/calendar/utils/seriesEdit.ts`)
  turns them into a move of the first event and its rule, on the clock of the event.
- A change of the rule applies to the whole series at once. `EventRepeatField` asks the server first what
  it would do (`previewRecurrence`), and `questionBefore` turns the answer into a question. It asks before
  a rule that ends the series earlier (`lastDayLeft`): "Does not repeat", a lower count, an earlier date,
  or a count that is used up sooner. A first end asks only when it is before today or the open day. It
  also asks before events go that were edited on their own. Other days that go while the end stays, as
  with a weekday taken out, ask nothing.
- New times come from `features/calendar/utils/eventTimes.ts`, which keeps the length of an event.
- A rule is read on the clock of the event, its last day too, and starts from the day of the event
  (`ruleWithPattern`). `biweekly` has interval 1, since the server doubles it. A rule that is gone is
  sent as `none`, because an unset field means untouched. The app holds the same rules in
  `recurrenceRule.ts` and `timePatch.ts` of `src/mobile/src/features/calendar`.

## Error handling

Global pipeline: rejected thunk -> `errorToastMiddleware` -> `friendlyErrorMessage()` (`@/config/errorMessages.ts`) -> toast. Therefore:

- No manual `toast.error()` in thunks; no custom error copy in thunks - `rejectWithValue(error.message)` is enough.
- New mappings go in `errorMessages.ts` (`STATUS_CODE_MESSAGES`, `HTTP_STATUS_MESSAGES`, `MESSAGE_PATTERNS`); suppression = return `null`.
- Rare manual toasts outside Redux: `friendlyErrorMessage` from `@/config`, toast only when non-null.
- Lint-enforced by `uniffy/no-raw-error-display` (shared plugin, web + mobile): `toast.error`/`toast.warning`/`Alert.alert` arguments and JSX may not carry raw `err.message`, `String(err)`, or interpolated `.status`/`.statusCode`. Helper calls are the sanctioned transformation; dev-gated diagnostic surfaces carry an inline disable stating the gate.

## Authentication

- Access tokens are memory-only (`memoryAccessToken` in `config/api.ts`) - **never persisted**; this is a security boundary. The interceptor auto-refreshes before calls.
- Authenticated `<img>`/`<video>`/`<audio>` resources use the asset-read cookie - contract, URL builders (`shared/utils/fileUrls.ts`), and the 401-retry listener are owned by `files-domain.md`. There is no service-worker auth proxy.
- **One session, one organization per tab.** Every tab shares one user-level session: `uniffy:auth` (localStorage, `features/auth/store/credentialStorage.ts`) holds the user, the session id and the rotating refresh token, and never an organization. The org id, slug, role and domain-admin domains are tab-local. A tab's organization lives in Redux and in `uniffy:tab-org:{userId}` (sessionStorage, `tabOrganizationStorage.ts`). `credentialMiddleware` writes it on every `setCredentials` that names an org and clears it on an org-less one, on logout and on a failed rehydrate. A reload refreshes into the tab org. A fresh tab or a sign-in lands in `uniffy:last-org:{userId}` (localStorage), the device's last pick. Both only name the org the refresh asks for: the refresh response decides, and authorization never comes from storage.
- **Shared stores are keyed by organization and user.** localStorage, IndexedDB and `persist:root` are shared by every tab of the origin, and another tab may be in another organization. A device-wide key holds preferences only. Store state that belongs to one organization loads when credentials name it, never at module init, and a boundary resets it without writing storage. `persist:root` is one blob every tab writes: `credentialSafeStorage` writes only the slices this tab changed, and the transforms in `app/store.ts` persist preferences, layout and opened view ids only, never content, filter values, reply or edit text, event prefills or open dialogs.
- **Content rests sealed.** Titles, names, filter values and typed text never go into localStorage, sessionStorage or a plain IndexedDB column; ids and layout may. A small JSON value goes through `@/shared/crypto/sealedValues` (database `uniffy-sealed-values`, one row per name, user and organization, bound to them as additional data). It holds the spotlight recents, the Log time picks, the active Files filter and unsaved view drafts. Larger data gets its own registered database on the same key (`uniffy-project-tasks`, `uniffy-uploads`).
  - The key arrives after sign in, and never on plain HTTP. Work from an in-memory copy, register it with `followSealedValues`, and store what waited in `onKey`. What the user did meanwhile wins over the value read back. A view changed before its stored draft arrived takes only the changed fields over it. `onForget` drops the copy when the key goes or a scope is cleared. `onWipe` follows a device clear: view drafts are unsaved work and are stored again at once, recents go unless the device never had them.
  - Tabs write the same row, so change a list or a map with `updateSealedValue`, which merges into what is stored. "Newest first" lists use `createSealedRecents` with `useSealedRecents`.
  - Reducers stay pure: `filesFilterMiddleware` and `viewDraftsMiddleware` load and store. Drafts stay in the store across a switch, since project ids are unique, but each rests under the organization it was made in. `takeStoredViewDrafts` moves drafts from `persist:root` to the middleware on every start, which seals them for the user who made them.
  - **URLs name ids, not content.** The browser keeps every URL in its history. `public/notification-worker.js` copies only the metadata fields `notificationTarget.ts` reads into the click URL; a new field there goes into its `TARGET_FIELDS`.
  - **Kept outside by decision.** The sign-in record, page titles, URLs and the organization slug a refresh lands in stay as they are. Nothing joins them without a decision.
- **A switch clears only this tab's memory.** `withSessionScope` (`app/sessionScope.ts`) resets data slices on `resetOrganizationScope`, retaining device preferences and layout (chat, calendar, Files view) and Projects views and drafts. Caches outside Redux reset for this tab only. Stores that another tab in another org may need stay.
- **A lost grant carries the org id.** A refresh that comes back without the tab's org dispatches `resetOrganizationScope` and fires `ORGANIZATION_LOST_EVENT` (`config/api.ts`), a `CustomEvent` whose `detail.organizationId` names the lost org, so cleanup drops that org's device stores for this user and nothing else. A switch or a lost grant never drops pending realtime edits (`notes-realtime.md`).
- **One key, changed under one lock.** `shared/crypto/storageEncryption.ts` owns the key of every encrypted store. The server's per-user seed derives a wrapping key, and the data key rests only wrapped by it (`uniffy_wrapped_dek`). Seed and open key live in memory.
  - Every change of the stored key runs inside `withKeyLock`, a Web Lock shared by all tabs. An RPC that replaces the seed runs inside it too, or another tab could meet the new seed with the old key and wipe the rows.
  - `syncStorageEncryption(userId)` (`config/api.ts`) opens the key at sign in and reload, and again on `STORAGE_KEY_CHANGED` or a stream gap. It retries until the user signs out. A replaced seed wipes the stores and makes a new key; other tabs take it over by `BroadcastChannel`.
  - `rotateStorageKey` replaces the seed and wipes ("Clear all devices"). `keepStorageKey` replaces it and keeps this browser's rows ("Sign out all others"). It brings the key in line first, so a clear this browser missed still wipes it. When the answer gets lost, `GetCacheKeySeed` names the seed this session replaced, and only rows under that one stay. `clearLocalEncryptedStorage` wipes this browser only.
  - A wipe drops the stored key first and the databases after it. When a tab holds a database up, `LocalStorageWipeError` says so: nothing in it is readable, stores stay in memory, and `syncStorageEncryption` finishes the deletion.
  - A wipe takes rows, not what a tab still holds: on `ENCRYPTION_REKEY_EVENT` open documents, unsettled messages and view drafts are stored again under the new key. When the user confirms to discard unsynced work, `SecuritySection` drops it from memory too, or an unsent message would still go out later.
  - `pendingSends` tells the other tabs by `BroadcastChannel` (message ids only) what was settled or given up. Ids are never reused: `preparePendingSend` refuses a settled one, and a loop over a list of sends asks `isSendSettled` before each. A session that ends in a tab calls `forgetStorageKey`, so the next account never writes under the old key.
  - The stored credentials can belong to a sign-in in another tab. Code that runs without a user action checks this tab's own store user first (`isSignedIn` in `config/api.ts`), and `refreshSession` refuses in a signed-out tab: it would spend the other tab's refresh token, which the server takes for a theft and answers by ending every session.
  - Every seal and open call names the organization of the row, or null when it has none. The row key is derived from the data key and that membership's seed. When an organization admin replaces the seed, `adoptOrganizations` runs the `purge` of every registered database for that organization and `ENCRYPTION_REKEY_EVENT` fires for it alone, so a handler asks `rekeyCovers(event, organizationId)`. Until a seed is here the data key seals the row itself and `ENCRYPTION_SEED_MISSING_EVENT` fetches it. `uniffy_organization_seed_tags` keeps a short hash of each seed the rows rest under. An answer without `organizations` comes from an older server during an update: it deletes nothing, and a tab without an open key asks again.
  - A new encrypted database adds its name to `ENCRYPTED_DB_NAMES`, so a wipe reaches it even when its module never loaded, and registers a close and a purge function at module level. `app/__tests__/organizationClear.test.ts` covers every store. Open it with a `blocking` handler that closes, or other tabs cannot wipe.
  - A row key derived from content uses `fingerprintForStorage`, never a plain hash.
- **Logout clears everything user-scoped.** `withSessionScope` resets data slices on `logout`, the tab org is cleared, and the user's device stores (sealed values, project tasks, uploads, unsent messages) go. `clearSealedValues(userId, organizationId?)` covers every sealed value and its copy in this tab. Sign-out through `useSignOut` also drops the storage key. A session that ends by itself (expiry mid-session in `clearAuthAndRedirect`, or found dead on reload in `rehydrateAuth`) drops project tasks and uploads but keeps the storage key, pending realtime rows, unsent messages and sealed values, so the same user's next sign-in picks them up. Caches outside Redux (upload engine, blob cache, URN metadata) are cleared by `clearSessionCaches`; sign-out goes through `useSignOut`. `sessionScopeMiddleware` runs before thunk middleware, aborts pending async thunks, and drops dispatches from work started in an ended session, including nested hydration actions.

## Admin surfaces

Two scoped surfaces - keep them separate (see AGENTS.md "Two Product Targets"):

- `/admin/*` = org admin (one tenant): members, groups, domain admins, permission defaults, org settings. Gate with `useAdminAccess()` (`@/features/admin`).
- `/platform/*` = platform admin (cloud operator, cross-tenant): `@/features/platform` pages behind `PlatformLayout` + permission gates. Platform pages never render tenant content outside a `SupportSession`.

New admin pages belong under the matching surface; domain-admin badges reuse the URN type color associations.
