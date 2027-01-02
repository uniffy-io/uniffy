---
paths:
  - "src/mobile/**/*.ts"
  - "src/mobile/**/*.tsx"
---

# Mobile App (Expo / React Native)

Conventions for the mobile client at `src/mobile/`. Expo Router app on React Native 0.86, React 19, ConnectRPC + TanStack Query, the same proto contracts as the web app (`@uniffy/proto`). Domain invariants shared with the backend and web live in their own rule files (`permissions.md`, `mentions.md`, `calls-domain.md`, `chat-domain.md`, `files-domain.md`, `notes-realtime.md`); this file owns structure and mobile-specific conventions only.

The layout mirrors the web app (`src/ui/src/{app,features,shared,config}`) on purpose so a change is easy to port both ways. `core/` here is the counterpart of the web `config/`.

## Source lives under `src/`

All app source is under `src/mobile/src/`. Config files stay at the package root (`app.json`, `metro.config.js`, `babel.config.js`, `tsconfig.json`, `oxlint.config.ts`, `package.json`) and `assets/` and `plugins/` (own config plugins) stay at the root too, because `app.json` references them. Expo Router auto-detects `src/app` as the routes root. Do not move config or assets into `src/`.

## Layering

Four layers plus design tokens. Dependencies point one direction only:

```
app  ->  features  ->  shared  ->  core  ->  theme
```

| Layer | Path | Holds | May import |
|---|---|---|---|
| `app` | `src/app/` | Routes only. Thin files, one per URL. The root `_layout` composition. | anything |
| `features` | `src/features/<domain>/` | Everything for one domain: screens, components, api, hooks, serializer. | features, shared, core, theme |
| `shared` | `src/shared/` | Reusable UI, hooks, and cross-cutting sub-domains used by 2+ features. | shared, core, theme |
| `core` | `src/core/` | App infrastructure with no domain logic: transport, query client, session, config, providers, cross-cutting types. | core, theme |
| `theme` | `src/theme/` | Pure design tokens (colors, typography, color math). | nothing |

`shared`, `core`, and `theme` must never import from `features` or `app`. `core` must not import `shared`. `theme` imports from no other layer. These rules are enforced by `no-restricted-imports` in `oxlint.config.ts`; a violation fails `./manage.py lint -s mobile`. If a shared or core file needs something from a feature, the thing is misplaced: move it down a layer, or lift the data fetch up into the route (`app/`) and pass it as a prop. `HubBar` is the pattern for the second case: it takes `unread` and `domainBadges` as props instead of importing the notification and chat hooks, and `app/(tabs)/_layout.tsx` supplies the values.

Feature-to-feature imports are allowed (chat uses agent and file components, projects uses `DateRow` of the calendar). Keep them shallow and obvious. When two features share a piece with no domain logic of its own, promote it to `shared` rather than deep-importing across domains.

## Path aliases

Every import uses an alias. Relative imports across modules are not used (only static asset `require()` paths are relative, and they resolve to the root `assets/`).

| Alias | Target |
|---|---|
| `@app/*` | `src/app/*` |
| `@features/*` | `src/features/*` |
| `@shared/*` | `src/shared/*` |
| `@core/*` | `src/core/*` |
| `@theme/*` | `src/theme/*` |
| `@uniffy/proto/*` | generated proto (`src/proto/gen/typescript`) |

`@/*` maps to `src/*` and exists only as a fallback. Prefer the layer aliases; they make the dependency direction visible at the import site.

## Routing

`app/` is routing structure, nothing else. A route file is thin and delegates to a screen that lives in the owning feature:

```tsx
// src/app/(tabs)/(home,notes,calendar,chat,files,projects)/chat/[id].tsx
export { ChatConversationScreen as default } from "@features/chat/screens/ChatScreen";
export * from "@features/chat/screens/ChatScreen";
```

The `export *` forwards any Expo Router route config the screen declares (`unstable_settings`, `ErrorBoundary`, `generateStaticParams`). Route files keep the `default` export that Expo Router requires; this is the one place a default export is expected. Screens and every other module use named exports.

Screen components live in `src/features/<domain>/screens/` and are named `*Screen.tsx` (PascalCase, e.g. `ChatScreen.tsx`, `NotificationPreferencesScreen.tsx`). Do not inline screen logic (state, RPC calls, styles) into a route file under `app/`. The route URL and its file path stay stable when the screen moves; only the delegation target changes. Layout files (`_layout.tsx`), route groups like `(tabs)`, and Expo specials (`+not-found.tsx`, `+native-intent.tsx`) stay in `app/`. Do not put non-route files inside `app/`; Expo Router treats files there as routes.

## Navigation

The folder decides. Every screen of a signed in person is a page of a tab and has the bottom bar. No screen checks the pathname for this, and there is no second bar over the root stack.

- **First screens** are in the group of their own tab: `app/(tabs)/(notes)/notes/index.tsx`. All other pages are shared routes in `app/(tabs)/(home,notes,calendar,chat,files,projects)/`, so each tab can hold them over its first screen. The groups never show in an address, `/notes/<id>` stays `/notes/<id>`.
- **The root stack** holds what covers the bar: `BARE_SCREENS` (sign in, invitation, MFA, choice of the organization) and `TASK_SCREENS`, one closed task that ends with Create, Save or Delete and comes up from below. A screen that saves each change at once is a page. Both lists are in `shared/navigation/rootScreens.ts`. Calls, full screen pictures and video lie over everything and are no routes.
- `HubBar` is the `tabBar` of the JS tabs and holds the domain wheel, so both exist once. `DomainStack` is the native stack of one tab. Each tab keeps its place. A choice of the open domain goes to its first screen, and Home always goes to the first screen of Home.
- **What a person opens from a screen opens in the stack of the open tab**, so Back returns to where they were. A literal path uses `router.push`. A path that is only known at runtime (search results, notifications, bookmarks, tags, mentions, Markdown links) uses `openRoute(path)`: it also takes the first screen of a domain and a start from a form, where a push would mount a second set of tabs.
- **A link from outside opens in its own domain with the first screen below it**: `inOwnTab` on a cold start, `openFromOutside` while the app runs. `ownTab` in `shared/navigation/tabRoutes.ts` says which domain that is. Calls belong to Chat, and what has no domain to Home.
- Back of Android goes through the stack of the tab to its first screen, then to Home, then out of the app. No screen adds a step of its own. Headers have a back button and no way to Home, the bar has that.
- **Pages of all tabs stay mounted**, each can be open in two tabs at once. A `BackHandler` belongs into `useFocusEffect`, a timer that reads from the server uses `usePageInterval`, and `useIsFocused` also knows about the tab. `useRefreshOnReturn` asks again for what is stale in the tab that is opened. A link param of a first screen (`/files?folder=`, `/calendar?calendar=`) is used when it arrives and then cleared with `navigation.setParams`, since mount happens once.
- **A session or organization change resets the root stack.** `AuthGate` dispatches `CommonActions.reset`, so every tab and page mounts again under a new key and nothing of the person before stays in any tab. `dismissAll` plus `replace` would keep the tabs of the previous organization. Module state that depends on the organization resets through `onAuthBoundary`.
  A person with one organization goes straight into it, as on the web. `select-org` is for those with a choice.
  A screen that ends or begins a session only lets go of `setHoldNavigation` and does not navigate: of two actions in one tick the second one wins, and the stack of before stays mounted.
  Until that reset the open screens keep the session they were opened in (`ScreensAuthProvider`), or each of them would ask the next organization for its content.
- Signed out, `AuthGate` opens `auth` and `accept-invite` and nothing else. On a phone the segments are empty in its first run, since the start link arrives late, so it asks the navigator then.
  A session that changes its person resets the stack as well. `accept-invite` also opens signed in: for another email it offers to sign out and comes back with the same link.
  It holds the path a signed out person asked for in memory and opens it once after sign in (`shared/navigation/wantedRoute.ts`). Never store it, a path can name content.
- `+native-intent.tsx` and `shared/lib/appLinks.ts` decide which links from outside open a screen. An address without a line in `ADDRESSES` opens Home. Its test goes through all files of `src/app`, so a new route needs a line there or a reason in the test.
  After Android ended the app in the background, a start from the icon opens the last link again. JavaScript gets the same address as for a second tap on that link, so only native code could tell them apart.
- `PAGE_TITLES` in `shared/navigation/tabRoutes.ts` and `TASK_SCREENS` give a route its title before its page draws. A route with a fixed title gets a line there. `BARE_SCREENS` have no header.

## Screen and header

A screen is `Screen` with a `ScreenHeader` and one body, `ScreenList` or `ScreenScroll`, as its first child. iOS looks for the scroll view there.

- `ScreenHeader` draws nothing, it configures the stack: the native bar on iOS (`ScreenHeader.ios.tsx`), the Material `TopAppBar` elsewhere. Render exactly one per route, in loading and error branches too. Actions and menus are data, never nodes. Two visible actions at most, search included, the rest goes to `menu`. A badge is red only when something waits for the person, a mere count is `badgeTone: "neutral"`. A form shows `primary` alone.
- The iOS bar is transparent over the content. Loading, empty and error states of a page go through `state` and `empty` of the body. A canvas pads itself with `useHeaderHeight()` on iOS and with nothing on Android.
- `Stack.Toolbar` reads its children by type. A wrapper component or a fragment among them is dropped, so only `ScreenHeader.ios.tsx` builds them. It keeps their identity stable, because the router registers header items by identity.
- **At most one row under a header**: a `ControlRow` with a `SegmentedControl` (2 or 3 fixed choices), a `ChipRow` (more, or made by people) or a period stepper. On a list it scrolls away, on a canvas it stays. The tabs of the Library stay too, because they switch between two lists. Search, sort and view belong to the header.
- **Filters are one funnel that opens a sheet**, always there and filled with its count while some are on: `FilterButton` at the end of the control row, or `filterAction` as the last header action of a screen without that row. One thing is in one place only, never in two menus of a screen.
- **Search is an own field in the bar on both platforms**, never `headerSearchBarOptions`. The native one of iOS counts as a presented controller, so a sheet over its results may not open, and on iOS 27 its close button reports nothing and its text observer can hang the app.
- The bar never draws an empty title string. `ScreenHeader` hides a title with an empty view, so the back menu of iOS still names the screen.
- Selection and unsaved changes use `ActionBar`, and `BehindActionBar` gives the content its room. It stands right above the bar, or in its place with `replacesBar` while items are selected. While items are selected the header has `selectAllAction` and nothing else, and a picked row has its mark and `accentSoft` under it. Zoom, today and legend of a canvas use `FloatingControls`.

### Markdown

`MarkdownRenderer` draws every text people wrote: notes, descriptions, messages, comments. No screen reads Markdown with an expression of its own.

- `shared/markdown/parseMarkdown.ts` stands on micromark and mdast, the parser family of the web app, and gives our own small tree (`markdownTree.ts`). There is one component per block. Outline and references of a note come from the same tree (`headingsOf`, `mentionsOf`).
- `density` decides the line breaks. `page` joins single ones, `message` keeps them.
- `[[[...]]]` and formulas are taken out before the parser runs and put back after it, or the line inside of a mention would split a table cell. Code gets its letters back as they were.
  The form of the brackets is written once for editor and reader, in `shared/mentions/pieces.ts`, so both agree on what is a tag, a video or an item with such a title.
- The expression for that has numbered groups. Babel takes the names out of named ones, so they work in vitest and not on a phone.
- `splitMarkdown` cuts a text into parts that mean the same alone, and the parse of a part is remembered. An edit by another person costs one part. Where a cut is not certain, the rest stays one part. The test with random texts has to stay green.
  `isPlain` spares plain sentences the parser, and one run of the parser reads many parts, since its start costs more than a short part. Links and footnotes that are explained elsewhere in the text need one run for all parts (`cutMarkdown`).
- **A long text is drawn in steps.** `useDrawnPart` reads and draws what fills the screen, and the rest follows while the app is idle. Nothing that was drawn goes away again, so a place, a player and a screen reader keep what they have. A page asks for it with `onWhole`. What stands below the text waits for that call, and so do the marks of comments, which need the whole text.
  A jump to a place that is not drawn yet calls `drawAll` first. A block that can hold many texts counts them in `textsIn` and takes a `limit`.
- `useKept` gives a block its key and its object back after an edit, so only a changed block draws again and a scrolled table stays where it is. Blocks, list items and rows use it.
- A page that changes under its reader sets `maintainVisibleContentPosition`. It looks at direct children of the scroll view only, so the blocks have to be direct children too (`blockStyle`). `DescriptionSection` gives its blocks straight to the page for this, so a page with one sets `gap={0}` and spaces its parts itself. What stands below the description is its child.
- **Code**: `codeColors.ts` holds the common languages of highlight.js and gives runs of one color out of the theme, no HTML. Long code that is still coming gets new colors with a rest in between (`useCodeColors`), and what has a color keeps it. `codeChunks` cuts code into pieces of lines, so new lines cost the layout of the last piece.
- **Formulas**: in a sentence `formulaWords` writes them in plain letters, E = mc², or shows the source as code when that is not possible. A block is drawn by MathJax as one path for react-native-svg (`formulaDrawing.ts`), with its size known before the first paint. One with an error shows its source. It refuses commands that define others, since what one text defines would count for every other one.
- `codeColors.ts` and `formulaDrawing.ts` are large and load with `require` at first use. Never import them from a module the start of the app needs.
- What can be wider than the page stands in `SidewaysScroll`.
- **Blocks look alike.** Code, contents, sound, notices and cards lie on `fills.group` without a line around them. They, pictures, videos and tables have the corner `RADIUS.block`. Only a table and a deleted card have a line.
- A footnote and its mark jump to each other through `ScrollIntoViewContext`, which `ScreenScroll` and `ConversationList` offer.
- Words are nested `Text`, never views. A scroll view inside of a block needs `flexGrow: 0`, or a chat bubble around it grows without end.
- A paragraph with a long press sets `accessible={false}` on Android. Otherwise a hardware key gives it the focus, and the page opens there with a box around it.

### Comments on words

`useTextComments` gives a page that shows a text its comments: marks in the text, the sheet, and a long press on
a paragraph that begins a comment on it. In the editor `useCommentOnSelection` does this for the selected words.
Only notes have such comments, as on the web. All other pages use `useCommentsAction`.

- **An anchor is stored as the web editor stores it**: `from` and `to` are places in its document, where each
  letter and each begin and end of a node counts as one, and `text` holds the words. `commentPlaces.ts` counts
  them out of the Markdown alone, since most notes have no rich text yet and an edit of a phone makes it old.
  `opens`, `closes` and `drawn` in `markdownLetters.ts` say how the web editor wraps a block. A test holds them to
  places that were read from the web, so a new kind of block needs its line there.
- **A stored place is right until somebody writes above it.** Then the same words closest to it count.
  `createMarkFinder` follows the words through the edits while the page is open, so a mark does not jump to the
  same words somewhere else. Words that are gone have no mark, and the list keeps their quote.
- `wordMarks.ts` puts the marks into the tree as `comment`. Only blocks with a mark are new objects, so `useKept`
  draws no other one again. It walks the letters in the order of `parseMarkdown`. Keep both alike.
- A mention or a link inside of a mark keeps its own tap. Of two marks on one word the shorter one opens.
- Code has no marks, as on the web. A comment on a picture, a video or a block names its place in plain words.
- **The stored words leave out mentions**, as on the web. While the words are found in the text, their quote shows the names, through `useQuote`: a deleted item is "Deleted note", and one without access "Private note".

### Pictures, video and sound

`shared/media` shows every picture, video and sound: those of a text through `MediaBlock`, those of a file page through the same parts.

- **The login goes to three routes of the own server and nowhere else.** `mediaSource` reads an address out of a text and keeps nothing but the two ids of a file. `mediaRequest` builds the address again out of them and adds the login. The loaders repeat headers after a redirect, and these routes never answer with one. Never give `assetAuthHeaders()` to an address that came from a text. Other servers load without login, over https only.
- **One player at a time** (`playback.ts`, wired up in `players.ts`). It is made at the press of play, a second one ends the first, and `playback.pause()` is for what needs silence, such as a call. Never use `useVideoPlayer` or `useAudioPlayer` for content.
- A player belongs to its track, not to a component. An edit that moves the block mounts it again, and `usePlayback` takes the running player over in the same commit. When nobody does, it ends. A page that loses focus pauses its own.
- A player that failed renews the login once and goes on at its place. An own video then asks for the copy of the server.
- Nothing starts to play by itself. When the network is back, the notice of a failed player gives the play button back (`onOnline`), while a picture loads again.
- Android reports the end of a player that has nothing to play yet, and a view may not outlive its player. `players.ts` takes care of both.
- `ScreenScroll` keeps its content mounted, so its parts ask `useNearScreen` and hold a picture or a silent player only close to the screen. Lists unmount on their own.
- The shape of a picture comes from the facts of its file, before its bytes. The server knows none for a video, so that one takes the shape of its first picture (`seenSizes`).
- A width in percent and an `aspectRatio` on one view ignore `maxWidth` in the height. Put the ratio on a child.

### Insets and keyboard

- `BarInsetContext` holds the height the bar covers, and 0 in the root stack. `ScreenList`, `ScreenScroll` and `FloatingControls` end clear of it. Anything else uses `useBottomInset()`. Never `insets.top` in a page, the header owns it, and never a `Platform.OS === "web"` inset.
- The shell does nothing for the keyboard, and the bar gets covered by it. `KeyboardProvider` turns window resizing off on Android, so each screen with an input makes its own room: `ScreenScroll keyboard`, `KeyboardStickyView` with `offset={useKeyboardOffset()}`, or `KeyboardSpacer`. `BottomSheet` moves itself.
- A minimized call puts a strip below the navigator. The navigator has its own `SafeAreaProvider`, so its bottom inset is 0 then. `useKeyboardOffset` and `KeyboardSpacer` add the strip. A `Modal` covers the strip as well, so its content takes `useWindowInsets()`.
- Focus a field with `focusField` from `shared/lib`, never with a timer. It waits for a sheet that is closing, and it asks Android for the keyboard until the window of a sheet that opens is in front. `autoFocus` of `TextField` and `SearchField` goes the same way. The one of a bare `TextInput` brings no keyboard in a sheet.

## Interface parts

A screen builds from `shared/components` and has no own button, row, chip, field, empty state or header.

- **Text**: `AppText` with a `variant` of the type scale. System font. Nothing below 11, no `letterSpacing`, no capitals by style. `FONT` holds weights (`fontWeight: FONT.semibold`), `MONO` is the code font, Poppins draws the word mark only since it has no Cyrillic. React Native scales `lineHeight` with the text size setting, so never multiply it by `fontScale`. Fixed heights of boxes still need that.
- **Press**: `Touch`, never `TouchableOpacity`. A bare `Pressable` only where nothing should light up, such as a scrim. `feedback="highlight"` for full width rows. Every target is at least `TOUCH` (44 and 48), a smaller drawing gets `hitSlop`. A `Touch` inside a `GestureDetector` that has a tap of its own gets no press on a phone.
- **Color**: `accent` is a fill, `onAccent` goes on it, `accentText` is for text, links and icons. `green`, `red`, `orange` and the other hues are text colors, under white use `danger`, `badge` and `success`. `textFaint` is for placeholders and disabled labels. Colors from the server go through `readableTint`. `DarkThemeProvider` fixes the dark theme for a part of the tree, as on the sign-in card, and shared parts follow it. No hex literals and no `color + "22"`, use `withAlpha` or `softFill`. `theme/__tests__/contrast.test.ts` holds the ratios for both themes and all accents.
- **Level**: `Screen`, `BottomSheet`, `ListGroup` and floating surfaces announce their background through `SurfaceLevelContext`. `useFills()` gives the fill that stays visible on it.
- **Modals**: iOS presents one per level and drops the request for a second one without a word. `useModalTurn` orders them, so closing one sheet and opening another in one handler is fine, and no caller waits. Every React Native `Modal` goes through it. A sheet on top of a sheet is rendered inside of it. A system dialog that opens after a request awaits `modalsSettled()` first.
- **System dialogs**: `Alert.alert` for an error or a question, always with a sentence under the title, `confirmDestructive` before something is deleted. On Android the look comes from the config plugin `plugins/dialog-theme`, so a change there needs a new native build. It repeats the colors of the theme as Android resources, and `dialogTheme.test.ts` compares the two. Android draws every button alike and ignores `style`, so the label names what is lost: "Delete tag", "Empty trash". "Delete" alone moves to the trash, and what leaves the trash says "Delete for good". Violet stays violet there, also with another accent.
- **Lists in sheets**: what scrolls at the end of a sheet is a `SheetScroll`, or a list with `useSheetScrollStyles`. It runs to the edge of the screen and holds the inset inside. With a button below it stays a plain scroll view.
- **Rows**: `ListRow`, full width and without a card in lists. `ListGroup` around rows for settings, forms and facts about one item. No row knows that it is the last one. The holder hides the line after it: `ScreenList`, `ListGroup` and `SectionHeader` do, other places wrap the rows in `Rows` or end them with `RowsEnd`. A bold title in a list means unread and nothing else. VoiceOver cannot reach a button inside a pressable row, so its action also goes into `spokenActions`.
- **Pull to refresh**: `usePullRefresh` gives a list its `refresh`. Never bind it to `isRefetching`, since events and a return to the page read again too, and the spinner would come down by itself.
- **Items**: a kind of content has one icon everywhere, from `CONTENT_ICONS` or `iconForUrn` in `shared/lib/contentIcons.ts`. A grid of notes, files or folders uses `ItemCard`. Letters of a person or an organization stand on a gradient from `theme/avatarGradients.ts`, the one the web app picks for the same name. Agents have darker ones, a group has an icon.
- **Forms**: fields that few people need sit behind a `MoreFieldsRow`. A switch is `Toggle`, inside of a `ToggleRow` most of the time. A field without a value says "Add", "None" is only for a choice.
- **States**: every list has loading, empty and error. `LoadingState` instead of a large spinner. `EmptyState` says there is nothing yet, `NoMatches` that a search or filter left nothing, `NotOpened` stands for a page whose item may be gone and takes the `error` of the read, since a server that is down is another reason. `AccessLost` takes the place of an open page whose item was deleted or closed to its person (`useLostAccess`), and nothing of the item stays, its name included. `RetryLine` stands for one part of a page. `onRetry` returns the promise of the read, which keeps the button busy. One press asks again for everything on screen that failed.
- **Offline**: TanStack pauses a read without a network, so it is pending, no error and not `isLoading`. A page asks `readState(query)`, never `isLoading`. `LoadingState`, `ErrorState`, `RetryLine` and the two bodies then say "You are offline" by themselves (`useOffline`, after 1.5 s), and the read goes on when the network is back. `PartState` or `LoadingState part` stands for one part of a page, `PartRow` for a form row. Never leave a row out and never show an empty state because a read has no answer yet. What is no query starts again through `addOnlineListener`.
- **Writes without a network**: an action a person waits for fails at once with "You are offline. Try again when you are connected.", keeps what was typed and stays usable. Every mutation does this by itself (`refuseOffline` in `core/api/offline.ts`), and `userFacingError` has the sentence. Small things that settle by themselves name `networkMode: "online"` and wait: read markers, drafts, reactions, bookmarks, the title of an open note. Work of the phone alone names `"always"`, such as storing or discarding a message. A field or sheet that empties or closes at the press asks `tellIfOffline` first.
- **Failures**: an action that fails tells the person. `alertFailure` from `shared/lib` is the `onError` of a mutation whose screen shows nothing by itself, and `sendOrRetry` sends what the screen no longer holds, such as an edited message. Only read markers, drafts and typing stay silent. A field is empty at the press of Send. When the message could not be stored or posted, its text comes back before what was typed since (`takeDraft`, `beforeTyped`).
- **Menus**: those of a header are native, actions of one row are an `ActionSheet`, a choice behind a chip is `usePopoverMenu`, one choice out of a short list is a `ChoiceSheet`. An action runs when its sheet is gone on iOS, so it may open anything. Icons come from `HEADER_ICONS`, one per action everywhere. Order: open and send, Bookmark, Share, Copy reference link, then Rename, Move to folder, Tags and the rest, then Delete alone.
- **Words**: "New X" starts something, "Create" finishes a new thing, "Save" a change, "Done" closes what saved on its own. "Bookmark", "Share", "Move to folder", "Download", "Try again", "Show more", "Select all" and "Select none", "Unread". The menu of an item says "Edit" and "Delete", without naming the item again. A span is "Aug 3 to 12". Ages at the end of a row are short, `formatCompactAge`. A task is named by its whole key, MOB-26. Empty: "No tasks yet". Error: "Tasks could not be loaded". Alert title: "Could not rename".
- **Grids**: cells of an equal share take `columnWidth`. Shares that make up exactly 100 % lose their last column to rounding on Android.
- **Many cards**: a board or table of hundreds uses `useNearCards` of projects. It draws the cards around the screen, a few new ones at a time, and a far one leaves empty room of its height. A card is drawn until it was measured once, since a guessed height would move what stands below it. The card in the air always stays, or the drag would end.
- **Drawings**: an `Svg` is painted into one bitmap of its full size, and Android ends the app on one above 100 MB. Lines on a canvas larger than the screen go through `SvgTiles` in `features/projects/components`, which draws only the tiles near the screen.
- A view that has an opacity only at times sets `collapsable={false}`. Android leaves plain views out of its tree, and ended the app when the label of a button came and went with its spinner.
- Platform values come from `perPlatform` and `isIOS` in `theme/platform.ts`. Web counts as Android there.

### Glass

`GlassSurface` is Liquid Glass on iOS 26, system blur before it and a solid tonal surface on Android. It is a container, children go inside.

- Only for what floats over content: the bar, the wheel, the chat composer, `ActionBar`, `FloatingControls`, the note format bar and the call banner. Never for rows, cards, bubbles, chips or sheets, nor for the call strip and call controls, which have nothing behind them. Native headers and menus bring their own.
- Glass cannot show other glass. A surface that comes to lie on another one, as the bar does on the open wheel, sets `onGlass` and keeps its content without an own effect.
- No opacity on it or on any parent, UIKit then drops the effect. Move it with a transform. No background, border, tint or clipping on it, the radius goes in through `radius`.
- A plain `View` around glass or a navigator needs `collapsable={false}` when its `pointerEvents`, `display` or accessibility props change. Fabric otherwise adds or removes its native view, and everything inside moves to another parent and is drawn again.
- Content has to run behind it, or it renders as a grey box. Lists use the full height, with `EdgeFade` between content and glass.

## Feature module anatomy

A feature is self-contained. Flat files at the feature root for the data layer, with `components/` and `screens/` subfolders:

```
src/features/chat/
  chatApi.ts            RPC client (createClient over the shared transport)
  chatStreamApi.ts      streaming variant when needed
  useChat.ts            TanStack Query read hooks
  useChatMutations.ts   TanStack Query mutation hooks
  chatSerializer.ts     proto -> view-model, and the view-model types
  components/           domain components (ChatComposer, MessageAttachments, ...)
  screens/              *Screen.tsx route targets
```

Not every feature needs every part; small features (bookmarks) are a hook plus an api plus a screen. Keep the query hook file and the mutation hook file split when both are non-trivial; combine them when the feature is small.

### Data layer flow

```
core/api/transport  ->  features/<d>/<d>Api  ->  features/<d>/use<D>  ->  features/<d>/<d>Serializer
   transport             RPC client              TanStack Query           proto to view-model
```

The transport, the streaming transport, and the query client are created once in `core/api/`. Auth token storage and the auth interceptor live in `core/auth/`. Feature API modules call `createClient(Service, transport)` and expose typed pass-through methods. Hooks wrap them in `useQuery`/`useMutation`. Serializers convert proto messages to view-model types and export those types.

### Timeouts and network resilience

React Native's Android fetch has no native timeouts, so an RPC without a deadline can hang forever on LTE. Every new domain and every new API call follows these rules:

- **Every RPC rides a shared transport from `core/api/`.** Never create a per-feature transport and never hit the API with raw `fetch` - `no-restricted-globals` in `oxlint.config.ts` enforces this across `features/` and `shared/`; the sanctioned non-RPC exceptions (asset reads, local `file://` URIs) carry an inline disable stating why. The same config bans `EXPO_PUBLIC_*` env vars (`uniffy/no-expo-public-env`) and CDN URL literals (`uniffy/no-cdn-urls`, both from the repo-root `lint/uniffy-oxlint-plugin.mjs`). The unary transports carry `DEFAULT_RPC_TIMEOUT_MS` (10s, `core/api/baseFetch.ts`) as `defaultTimeoutMs`, so a pass-through api method gets a bounded deadline for free. This is the interactive tier: list, get, create, send.
- **RPCs that legitimately run long get `SLOW_RPC_TIMEOUT_MS` (60s) per call, set inside the feature's api module** - not at hook or screen call sites. `filesApi.ts` is the reference: `uploadChunk`, `completeUpload`, `copyItems`, `deleteFile`, `deleteFolder`, `emptyTrash` pass `{ timeoutMs: SLOW_RPC_TIMEOUT_MS }`. Qualifying means real server-side storage or export work; "might be a big list" does not qualify (paginate instead).
- **Server-streaming RPCs use `streamTransport` and carry NO deadline.** A call timeout would kill the long-lived stream. The consumer owns liveness and reconnection instead: the chat stream (`features/chat/useChatStream.ts`) is the reference - heartbeat watchdog (abort after 2.5 missed 30s server heartbeats), exponential backoff with jitter, restart kick on AppState active and connectivity regained. A new stream consumer copies that shape; a stream without a watchdog silently goes half-open on LTE and never recovers.
- **Cancellable or retried calls accept `options?: { signal?: AbortSignal }`** in the api method and thread it to the client, so hooks can abort in-flight work (see the upload pipeline). React Native's `AbortSignal` has no `throwIfAborted`, although browsers and tests have one. `core/api/throwIfAborted.ts` stands for it.
- **Calling a read off is no failure.** When the chat stream connects, `chatRecovery.ts` replaces every read that began before it, since its answer may be older than an event. A query without data reads again by itself and stays pending until the server answers, so only a refusal of the server ends it as an error.
- **A change that arrives during a first read is not in its answer.** `AppQueryClient` lets that read finish and asks once more when `invalidateQueries` names the query in the meantime. So an event handler always invalidates what it changes: while the first read runs there is no list to write into.
- **A deleted item leaves every list.** `itemLists.ts` knows the lists of each kind and reads them again after an event about access or a deletion, and when a page finds its item gone. The server tells nothing when a project is deleted, so the lists of projects also read again each time their page comes to the front (`useReadOnReturn`).
- **What others change is read again by event.** `notificationEvents.ts` says what each event of the stream reads. `itemPages.ts` knows the queries of an open page, `itemLists.ts` the lists of each kind. Both go through `readSoon`: one read for a burst, and never two at a time under one key. A new query of a page or list gets its line there. Its key holds the organization second and the id of the item third. The feed of a project also writes into the open page of a task.
- **The server does not tell everything.** `CONTENT_CHANGED` comes for tasks, events and calendars only. A new name of a folder comes with the change of its mentions. Of a renamed file, project or note there is no event, and a comment is told only to those who wrote in the thread, by a notification. So files and projects read again when their page comes to the front (`useReadOnReturn`), and comments also each time a page opens.
- **An access event without an id is about every item of its kind**, since the defaults of the organization changed. The open pages and the lists of the kind read again, spread over five seconds.
- **Rows of a conversation or thread change through `changeMessages`.** Until the server has answered once they carry the date 0 (`isUnanswered`). The screen then shows that earlier messages are missing, and the first answer keeps those rows. Nothing may cancel that first read.
- **A timer that repeats a failed read must not take the error off the page.** TanStack calls such a query pending again, so a page asks `failedWithoutData` before it looks at `isPending`.
- **A server address is typed by a person.** `normalizeServerUrl` keeps the origin of it, and `authErrorMessage(error, server)` says what is wrong with it: no https, no valid certificate, another server or none. A store build refuses plain http, and only the text of that error tells it from a silent server.
- **A start without an answer keeps the session.** `askUntilAnswered` repeats the question, and after 5 s `ServerSilent` offers to ask at once or to sign out. `logout` takes the user from the stored token then, so the data of that person is checked and deleted as always.
- **Connectivity and focus are already wired** (`core/api/connectivity.ts` feeds TanStack's `focusManager`/`onlineManager`). New query hooks get foreground refetch for free; do not add per-screen AppState refetch listeners.
- **A silent server counts as a lost network.** Android tells late that the network is gone, and nobody tells that the server was down. `watchServer` sees it in the unary calls: after one without an answer, the next answer reads the failed queries on screen again and runs every `addOnlineListener`, at most once in 30 seconds. A page needs no timer for that, and its "Try again" stays for the impatient.

### Data on the device

Content rests sealed, and its key opens only with a seed from the server.

- `core/auth/storageKey.ts` owns the keys. SecureStore holds each store's key wrapped by a key derived
  from the user's server seed (`GetCacheKeySeed`), and the seed stays in memory. Never store a raw key.
- A store calls `registerSealedStore` once and gets its key from `storageKey(store, userId)`. That call
  wipes rows no key can open, and rejects without touching anything while the server is unreachable.
  Encrypt and insert in one queue with `wipe`, or a row can land under a key that was just replaced.
- `syncStorageSeeds` asks for the seed again when the app returns to the foreground, on
  `STORAGE_KEY_CHANGED` and on every `READY` of the stream, and repeats until the server answers.
- The app can be newer than a self-hosted server for a long time. An answer without a field the client
  relies on must never lead to a wipe.
  `keepStorageKeys` rewraps when this phone signs the others out. It brings the keys in line first, so
  a clear this phone missed still wipes it. When the answer got lost, `GetCacheKeySeed` names the seed
  this session replaced, and only rows under that one stay. `clearStorageKeys` clears every device.
  `forgetStorageKeys` runs when a session ends.
- Nothing that runs inside the key lock may wait for a store's queue, since a store waits for the lock
  from inside its queue.
- Rows of an organization are sealed with `organizationKey`, derived from the store's key and that
  membership's seed, and opened with `openSealed`. When an organization admin replaces the seed, every
  store runs `wipeOrganization` for it, in its own turn while the app runs. Data of other organizations stays.
  SecureStore `storage.tags.<user>` holds a short hash of each seed the rows rest under. An answer without
  `organizations` comes from an older server during an update: it deletes nothing and opens no first key.
- `chunkedDrafts.ts` reads drafts kept as SecureStore chunks. Open the key before reading
  them, since a cleared organization loses its rows and chunks right before the first key opens. `wipe`
  deletes them only when a key was replaced: with no key yet they still wait to be moved.
- `openStorageSeed` loads the seed at sign-in and at start, so a later network failure does not stop storing.
- A key that cannot be opened yet is not an empty store. `readStoredDrafts` and `readRetainedUpdates`
  reject then, the document session tries again, and sign-out counts the document as unsynced.
- A wipe takes rows, not what the running app still holds: `features/chat/pendingSends.ts` stores
  unsettled messages again under the new key. Sending never waits for the server to hand out the seed.
- `AESSealedData.fromCombined` takes bytes only on Android, although its type also allows base64.
- Sign-out drops the key before the rows, so a wipe cut short leaves nothing readable.
- Every `Image` with user content sets `cachePolicy="memory"`; the default writes the file to disk.
- `core/storage/temporaryFiles.ts` deletes picker copies (on iOS also the document inbox) and downloads: after use, at start and at
  every auth boundary. A new flow that writes a file to the cache directory adds its folder there.
- Transports send `credentials: "omit"`, so the native cookie jar never stores the asset cookie.
- Never load a PDF in a WebView on Android. It cannot show one.
- AsyncStorage holds ids and preferences only.

### Mentions

`<Mention urn label />` stands wherever a text holds a reference. It is nested text, icon included, so it wraps with its sentence. `label` is the stored name and only what is shown until the server has answered.

- **One store** (`mentionStates.ts`, wired up in `mentionStore.ts`) holds what the server says about each reference. Whatever shows one watches it: `useMentionState` for a reference, `useLiveText` and `useLiveNames` for a text in a list or preview. Those on screen ask together, 100 per call and one call at a time. Never call `resolveUrns` for a mention.
- The stream patches the store, and only what shows that item is drawn again. After a gap, a return to the app, a change of access or another organization it asks again about what is on screen.
- **A deleted item has no name.** Every place that prints a stored name goes through `mentionName`, or through `useLiveText` and `mentionsAsWords`. That holds for previews, rows, copied text and notifications. Only the notice that an event is cancelled keeps the name of the event, and a text field shows the stored names.
- A mention of a message, and a web link to one (`/chat/<id>#<message>`), opens `/chat/<id>?message=<message>`. `useLinkedMessage` lands there once and sends a reply on to its thread. Every jump to a message goes through `useRowJumps`.
- A new fact is one line in `FIELDS` of `mentionState.ts`, and one in `mentionFact` (a word in the sentence) or `mentionDetails` (the sheet), and `cardFacts` where the card says it in another way. A new type needs a glyph, `scripts/content-icons-font.py` draws it into the font.
- A tap opens the item, a hold opens `MentionSheet`. A type without a screen opens the sheet for both, a deleted item neither. A `BottomSheet` that shows mentions wraps its content in `MentionSheetScope`, or their sheet could not open on top of it.
- A screen reader reads a message as one element. `useMentionActions` gives it the same two actions.

**Cards.** With the setting "Card" (`mentionDisplay` in `ThemeContext`, the same one as on the web) a mention that stands alone in its paragraph or list item is a `MentionCard`, a block with the name, up to three facts and at most one action.

- `Paragraph` decides and cuts the words around a card (`cardParts.ts`). Headings, cells, quotes and footnotes never have one, nor does a text whose `MarkdownRenderer` has no `place`. People, teams and agents have none either.
- "Show as card" and "Show as text" of the sheet count for one reference and one `place`, and stay on the device (`mentionLooks.ts`).
- **The height of a card never depends on an answer.** It follows from `cardLines` of the type and from `hasCover` of the stored name, and empty lines give it. A title of two lines takes the place of the last fact, so `cardFacts` puts the most important one first.
- A card has a width of its own, or a chat bubble would shrink to its words.
- A card joins a call through `JoinCallContext`, since `shared` knows nothing of calls.

### Text fields with mentions

A field shows a mention, a tag, a media file and the contents block by their names. `ShownText` in
`shared/mentions/shownText.ts` is that text with its pieces: where each name stands, and its source
letter for letter.

- **Never search a text for a label.** Two items can share a name, and plain text can look like one. Going
  back to the source is `sourceOf`, and every change of a button goes through `splice`, `insertMention` or
  `wrapSelection`, which move the pieces.
- `useShownField` holds the text of one input, `useMentionInput` also takes picked references. `onEdit`
  runs for a change of a person and for nothing else, so what `load`, `show` and `merge` bring is never
  sent by itself. A field that saves does it from there, never from an effect on the text.
- A letter that changes inside of a name makes plain text of it. A name that is taken out takes its whole
  source along.
- Read Markdown out of `withoutNames(shown)`, or a file called "1. intro.mp4" becomes a list.
- Code keeps its brackets, and a mention in a table row is written with an escaped pipe.
- Diffs of a source keep pieces whole, `typedDiff` for own typing and `fineDiff` for a rewrite of others.
  `typedDiff` pairs the lines of a list, so new numbers change digits and never the words of somebody else. One
  change goes out instead when that is not larger, or a joined paragraph would move as a whole.
- After a merge a key can still belong to the text from before it. `createShownField` finds out by the place of the
  key, and `origin` tells the live document. Give `schedule` that text, since a guess from sizes alone brings back
  what a person just deleted.
- The editor has its text as children. Android places the cursor before or after it shows that text, and a
  new text keeps the distance of the cursor to the end. So a change that was not typed goes through
  `heldSelection.ts`. It sends the place that this text makes right (`placeAhead`), or nothing when the text
  brings the cursor there by itself, and it corrects a wrong place only once the text is drawn. Without that
  the next key lands in another place. The input keeps what was typed while its children stay the same, so a
  key that changes nothing raises `placing`.

### Writing a note or a description

`shared/editor` is the one editor for both. `useTextEditor` holds the text, its tools, its sheets and the live
document behind it. `EditorScreen` shows that as a page, `EditorField` as a field of a form. A feature adds
only what is its own, such as the title of a note.

`EDITOR_RULES` is what the editor adds to a plain field: `show` makes the shown text out of a source, and
`answer` says what a key brings with it. A field without rules types what the person types.

- **Lists** are read by `listLines.ts` and changed by `listEdits.ts`: Enter, Backspace and the buttons for a
  level. They give back small changes for `applyChanges`, never a new text. Only Enter alone gets an answer, so
  pasted lines stay as they are.
- **Enter in words starts a paragraph** (`paragraphEdits.ts`), since a single line break reads as a space. It
  writes the empty line that the web editor writes, in a quote with its marks. On an empty line it is one more
  line break, so a second Enter out of habit reads the same. Code, and a table or a formula that is written by
  hand, take a plain line break. Backspace at the start joins both in one press, and the first letter on an
  empty line gets room to the words above and below. `partFormats` ends bold words in front of the cut and
  begins them again behind it.
- **A closed block** is a table, picture, video, sound, contents block or formula, and each fence of a code
  block. `closedBlocks.ts` shows it by a name and moves, deletes and replaces it as a whole. A key that would
  tear it gets its answer from `keepBlocksClosed`. A tap opens `BlockSheet`. Before it writes, `findBlock`
  looks for the block again, since somebody else may have changed it while the sheet was open.
- **Keys come faster than answers.** The input reports texts without the answer until it has drawn it, and
  `createShownField` puts those keys behind it. Test a new rule with `report` in `closedBlocks.test.ts`, which
  plays such an input.
- **A page can be slow.** A key that the input sent before it got the answer waits for the render, so the field
  counts the age of an answer from `handedOver`, up to the time the key was pressed (`pressedAt`).
- **Android reports in its own way.** A busy app hears of Enter and the next letter at once, and an input can
  repeat a text from before it showed the answer. `selected` tells the field that the answer is on screen,
  and only then the same text means that a person took the answer out.
- **A new line goes out with its first word**, and so does a space at the end of a line and a mark without words.
  Without a word they go after `WORDS_WAIT_MS` (`textBinding.ts`). The web editor takes such spaces and an empty
  paragraph at the end away. It writes that as one replace up to the cursor of its person, and a word typed
  meanwhile would land there.
  `spaceBehindMark` and `withSpace` give the space of the item back with its first letter.
- **An `@` asks as in chat** (`FieldSuggestions`), but in the order of the search, which is the one of the web
  editor. The list takes room from the page, and the written line scrolls above it. In code an `@` is a letter.
  Search knows every domain, so the app hands it to the editor through `MentionSearchContext`.
- **A text that is saved by a button is kept on the device** until then (`useKeptText`): a new note, and the
  description of a series. It rests with the other drafts under a key of its own (`keptTexts.ts`) and counts as
  unmerged, so no drain sends it. The next editor for the same thing offers it as a recovered draft, and it goes
  after Done, Discard and sign-out. Sign-out says which text would be lost (`unsyncedEdits.ts`).
  A new note also offers what this device kept of an item that is gone.
- **A title wraps and is one line.** `TitleInput` takes line breaks out of a paste (`oneLine`). Enter goes on to
  the text when that comes next, as in a note, a new task and a new project.
- **The field has its own undo.** The one of a keyboard keeps places from before an answer and would tear words
  in other lines. A change away from the cursor counts as undo and goes one step back in the history of the field.
- **Long texts.** For new children of the input Android takes and measures the whole text again, and the time grows
  with the square of the parts that have a look. So `createLooks` (`looks.ts`) joins neighbours that look the same
  and gives looks to about 100 parts, around the cursor or the middle of the page. That range stays while a person
  writes, or lines would break anew above them. From `LONG_TEXT` on, looks wait for a pause (`useLateLooks`) and
  the input has the height that Android told (`useInputHeight`).
- **Children of the input can only stay old when it took them.** React Native refuses a text while more keys wait, and
  takes the same one together with a later key. That would delete the keys in between, so `useLateLooks` lets looks
  wait only behind a text that was taken. `takenText.ts` counts a text as taken when a key was pressed after it was
  drawn, which `afterDrawn` tells. A fixed time would not do, since a long text takes longer on a slow phone.
- **The page stays where a person reads.** Android scrolls to the cursor for each new text of the input, also for a
  change of somebody else. `isAway` turns that off from the first drag to the next key or tap.
- **A box of the reading page** is found by its place in the source (`boxPlaces`, `tickIn`) and its words. When
  an edit of others leaves a doubt, the tap does nothing. `useLiveReading` changes one letter of
  the `Y.Text`, through `changeDocument`, for those who may edit. Others get boxes without a press.
- Hermes has no `toSorted`, `toSpliced` and `toReversed`, although the tests have them.

### Descriptions of tasks and events

- The page shows a description with `DescriptionSection` and `useLiveReading`, so it follows the typing of
  others. A tap on Edit opens `DescriptionEditor` on a route of its own. `notes-realtime.md` owns the rules of
  the live document.
- **The form of an item that exists has no description**, and a save of it never sends one. It would write an
  old text over the live one. A new item has an `EditorField` and sends the text with Create.
- **A series has no live document**, since a change of it asks for its reach. Its editor says "Saves on Done",
  and Done asks which days. Its recovered draft takes the place of the text and keeps the base it was written on,
  since the server joins it with what others changed. `eventRow` tells a series, one of its days and an edited
  day apart.
- **The newest text wins.** The server writes live edits into the item at a checkpoint, so an answer can be older
  than what the page showed. `liveTexts.ts` remembers the last live text, and `newestText` takes the later one.
- `EditorField` takes files of Uniffy only, since a new item has nothing to attach a file of the phone to. The
  form gives `toolsHeight` to its `ScreenScroll`, or the bar and the list of an `@` cover the written line.
- The height of an `EditorField` comes from the same text behind it. Android measures an input without the line
  an Enter just began, and then scrolls the first line out of sight.

### Cursors of other people

- The presence of a text holds two places per person. `cursor` is the one of the web editor, in the rich text
  (`prosemirror`). `textCursor` is a place in the Markdown, which two phones share letter for letter, also in a
  text without a rich one. A phone sends both and never `markdownEditor`. Nothing of it goes into the document.
- `markdownLetters.ts` reads the letters of a Markdown source without its marks, `fragmentLetters.ts` those of
  the rich text. Where both have the same letters a place is certain. Where they differ, `carryIndex` rests at the
  last letter that both have. Keep the two alike: a mention, a picture or a line is one letter, and each
  paragraph, cell and code block is a block.
- `RemoteCursors` is a layer over the input that sets the same text once more without color, so the phone breaks
  its lines the same way. A change of the font, the size or the line breaks of the input belongs there as well
  (`EDITOR_TEXT`, `looks.ts`). Never style the input for a cursor. Android then replaces the whole text and
  takes the word away from the keyboard.
- Android draws text black when its color is "transparent". A color with an alpha of 0 is fine.
- `useOwnCursor` sends at most every 120 ms, only a place that changed, and only when somebody else is there. The
  cursor goes away with the focus, the edit access and the app in front.
- The server passes on one question about who is there per document and socket in five seconds. The editor opens
  the document again right after the reading page, so `queryAwareness` waits for that time.

### Inserting into a text

- `shared/files/pickFiles.ts` is the only place that opens the camera, the photo library and the file picker.
  Files of the phone go up with `uploadAsset`, which reads one chunk at a time from the disk. It asks iOS for
  compatible files, since by default it hands over HEIC, which most browsers cannot show.
- **A file keeps its place with a sign** (`uploadSigns.ts`), one letter in the shown text without a source. So
  nobody else sees a file that is not there yet, and edits above it move its place. `useUploads` uploads one
  file after another, attaches it to the item, and only then puts the entry in place of the sign. A new note
  gets its files attached right after it was created.
- **An entry waits for a pause in typing** and goes in with `editByItself`. A key from before can still bring
  the sign back or take it away, so both are looked after until they stay.
- `placeForBlock` and `putBlock` find the place for a picture, a video, a sound or a table: at the cursor, or
  after the block that would break there, with the indent of its list item or quote. `fileMarkup.ts` writes what
  the web editor writes, letter for letter. Any other file is a mention.
- After a picker a field takes its cursor late. `inFront` waits for that before the files are handed over.
- **A table opens in `TableSheet`** (`useTableSheet`). Rows and columns have ids, so a cell is known after a
  move. `saveTable` looks for the table again, merges what others did meanwhile (`mergeTables`) and writes only
  the cells that changed, each as an edit of its own. When both changed the same cell, the sheet stays open and
  offers to add the own table below. It never drops words.
- A sheet with a field of its own, such as a cell, holds a `ReferenceSheet` inside for mentions. The picker of
  `openReferencePicker` belongs to the page behind it.
- A pipe in a cell is written escaped (`cellSource`), also inside of a mention.

### Repeat rules


A new rule of a series can remove days. Before a save the event form asks the server which edited events go
(`editedDaysLost`), and `questionBefore` turns the answer into a question or into none. Both say the same as
the web. Without an answer nothing is saved.

### Project tasks

`useProjectTasks` holds one copy of a project in the query cache and keeps it equal to the server
through `SyncProjectTasks` (`taskSetSync.ts`, server side in `backend.md`). It lives in memory only.

- The tasks sit under `taskSetKey` and are only changed in place through `taskSet.ts`. The query under
  `taskSyncKey` reads the feed. Never invalidate or refetch the first; call `requestTaskSync` after a
  write.
- An optimistic change goes through `editTaskSet`, which keeps it apart from the server's rows until
  the answer settles it. Do not patch the cached tasks.
- `tasks` stays empty until every task is in, so check `complete` before showing a count or an empty
  state.
- `viewFilter.ts` and `viewSort.ts` evaluate a view on the phone. They, the web evaluator and the
  server's SQL are held to `src/proto/tests/fixtures/view_filter_cases.json`; a new operator or field
  starts with a case there.

## Cross-cutting placement

Concerns used across many domains do not belong to any one feature:

- `shared/comments`, `shared/presence`, `shared/permissions`, `shared/directory`: cross-cutting sub-domains (api + hook + serializer + the sheet/badge component). `useDirectory(ids)` holds the first page of people and groups plus the ids it is given; pass every id a screen shows, or people beyond that page have no name. A list to pick from comes from `usePickerRows` or `usePeoplePicker`, which search on the server.
- `shared/media`: pictures, video, sound, the full screen viewer, thumbnails, the addresses of files and `useFile`.
- `shared/mentions`: the leaf mention primitives (`MentionToken`, `ReferenceChip`, `useMentionInput`, `ShownText`) that have no feature dependencies, and `MentionSearchContext`.
- `shared/editor`: the editor of notes and descriptions, as a page and as a field of a form.
- `shared/files`: the files api, the pickers and the upload.
- `shared/realtime`: the socket, the live documents with their drafts and drains, and presence.
- `shared/components`, `shared/hooks`, `shared/lib`: generic primitives (see "Interface parts"), generic hooks (`useTheme`, `usePullRefresh`, `useSheetTarget`), and pure utils. Days, dates and proto timestamps have their helpers in `shared/lib` (`days`, `zonedTime`, `dateFormatting`, `timestamps`).
- `shared/navigation`: the bottom bar and the domain wheel, the stack of a tab, stack options, insets, `openRoute`.
- `features/mentions`: `ReferencePicker`, the sheet an editor opens to insert a reference, the inline `@` suggestions of chat and `FieldSuggestions`. They orchestrate search, so they are feature-level, not shared.
- `core/providers`: the global providers (`AuthContext`, `ThemeContext`, `UniffyContext`). They depend only on `core`. The call provider lives in `features/calls` since it is calls-domain state.
- `core/types.ts`: cross-cutting types (`Domain`, `CurrentUser`).
- `theme/`: `theme.ts` colors, `tokens.ts` space, shape and motion, `typography.ts`, `contrast.ts`, `platform.ts`. Read colors through `useTheme()` (returns resolved dark/light colors plus `isDark`), not by importing raw token maps into components.

Calls render as a global overlay mounted from `_layout`, not as a route, but everything calls-related still lives in `features/calls/` (api, hooks, serializer, LiveKit glue, `CallContext`, components).

## Conventions

- Named exports everywhere. The sole default export is a route file's re-export of its screen.
- Filenames are PascalCase for React component modules (`ChatScreen.tsx`, `AuthContext.tsx`, `ChatComposer.tsx`) and camelCase for everything else (`chatApi.ts`, `useChat.ts`, `queryClient.ts`). No kebab-case. `unicorn/filename-case` in `oxlint.config.ts` enforces this across `features/`, `shared/`, `core/`, and `theme/`; `app/` is exempt because Expo Router owns those names (URL segments plus specials like `+not-found`, `[id]`, `(tabs)`).
- Static assets stay at the root `assets/`. Reference them with a relative `require()` from the file's location, or add an `@assets` alias if the depth becomes awkward.
- Platform variants use the `.native.ts` / `.ios.tsx` / `.web.tsx` suffix (for example `features/calls/livekit.ts` + `livekit.native.ts`); import the base specifier and let Metro pick.
- A phone has neither `Buffer` nor `document`, and unit tests have `Buffer`, so a package that picks its code by them fails on a phone only. Base64 goes through `core/base64.ts`, and lint refuses `lib0/buffer`.
- No barrel `index.ts` files today; imports target the concrete module. If barrels are introduced later, they do not change the layering rules.
- Unit tests sit beside their feature in `features/<domain>/__tests__/*.test.ts` and run with `./manage.py test -s mobile` (vitest; `vitest.config.ts` mirrors the tsconfig aliases). They cover pure modules only; nothing that imports React Native or Expo runs there. The web suite never imports mobile code.
- Follow `comment-discipline.md`: no plan/phase/PR references in code or identifiers, no decorative dividers, no restate-the-name docstrings.

## Adding a feature

1. Create `src/features/<domain>/` with the api, hook(s), serializer, `components/`, and `screens/` you need.
2. Add route files that re-export the screens, see "Navigation" for the folder.
3. Cross-cutting pieces go in `shared/` or `core/`, never inside another feature.
4. Run `./manage.py lint -s mobile` to confirm no layer boundary is crossed.

## Adding a screen to an existing feature

1. Write `features/<domain>/screens/<Name>Screen.tsx` from `Screen`, `ScreenHeader` and `ScreenList` or `ScreenScroll`.
2. Add `<domain>/<route>.tsx` in the shared group of `app/(tabs)` that re-exports it as the default. Only a closed task goes to `app/<domain>/`, with a line in `TASK_SCREENS`.
3. Give it a line in `PAGE_TITLES` when its title is fixed.
4. Keep all logic in the screen; the route file stays two lines.
