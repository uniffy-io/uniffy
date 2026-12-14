import { memo, useCallback, useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { useLocation } from "react-router-dom";
import { useAppSelector } from "@/app/hooks";
import { EditorHeader } from "@/features/notes/components/editor/EditorHeader";
import { CrepeEditor, type CrepeRealtimeBinding } from "@/components/editor/CrepeEditor";
import { cn } from "@/shared/utils/cn";
import { MarkdownSplitEditor } from "@/features/notes/components/editor/MarkdownSplitEditor";
import { ReadOnlyViewer } from "@/features/notes/components/editor/ReadOnlyViewer";
import { CanvasEditor } from "@/features/notes/canvas/CanvasEditor";
import { parseCanvasContent } from "@/features/notes/canvas/types";
import { useMyContentRole } from "@/features/permissions";
import { roleCanEdit } from "@/shared/utils/contentRoles";
import { ContentType } from "@uniffy/proto/common/v1/common_pb";
import { NodeType } from "@uniffy/proto/notes/v1/notes_pb";
import { findHeadingBySlug } from "@/components/editor/utils/headingScroll";
import {
  EditorHandleContext,
  MarkdownRecoveryContext,
  type MarkdownRecoveryActions,
} from "@/components/editor/EditorHandle";
import type { EditorHandle } from "@/components/editor/EditorHandle";
import { NoteTitleBlock } from "@/features/notes/components/editor/NoteTitleBlock";
import { FloatingFormattingToolbar } from "@/components/editor/toolbar/FloatingFormattingToolbar";
import { useNoteRealtimeSession } from "@/features/notes/realtime/useNoteRealtimeSession";
import { useInitialSync } from "@/features/realtime/hooks/useInitialSync";
import { RealtimeConnectionNotice } from "@/features/realtime/components/RealtimeConnectionNotice";
import { useCanvasRealtimeSession } from "@/features/notes/realtime/useCanvasRealtimeSession";
import { ErrorBoundary, PageLoader } from "@/components/feedback";
import { isNoteLoading } from "@/features/notes/utils/noteLoading";
import { noteAffordances } from "@/features/notes/utils/noteAffordances";
import { EditorErrorFallback } from "@/features/notes/components/editor/EditorErrorFallback";
import type { SerializedNote } from "@/features/notes/store/notesThunks";

// A load shorter than this shows no spinner, so opening a note never flashes one.
const LOADING_SPINNER_DELAY_MS = 300;

function renderEditorErrorFallback({ reset }: { error: Error; reset: () => void }) {
  return <EditorErrorFallback onRetry={reset} />;
}

/** Scrolls to the heading the URL hash names, polling because the editor renders async. It holds
 * the route subscription so a navigation does not re-render the whole editor. */
function HeadingHashScroll({
  noteId,
  content,
  scrolledRef,
  visibleSurface,
  settled,
}: {
  noteId: string;
  content: string;
  scrolledRef: RefObject<string | null>;
  visibleSurface: () => Element | null;
  /** The editor on screen is the one that stays, so nothing swaps under a scroll. */
  settled: boolean;
}) {
  const { hash: locationHash } = useLocation();

  useEffect(() => {
    const hash = locationHash.replace(/^#/, "");
    if (!hash || !content) return;

    if (scrolledRef.current === `${noteId}#${hash}`) return;

    let attempts = 0;
    const maxAttempts = 20;
    let rafId: number;

    const tryScroll = () => {
      const heading = findHeadingBySlug(hash, visibleSurface());
      if (heading) {
        // The swap copies the preview's offset and unmounts it, which would stop a smooth scroll
        // short of the heading, so the preview lands at once.
        heading.scrollIntoView({ behavior: settled ? "smooth" : "instant", block: "start" });
        scrolledRef.current = `${noteId}#${hash}`;
        return;
      }
      attempts++;
      if (attempts < maxAttempts) {
        rafId = requestAnimationFrame(tryScroll);
      }
    };

    const timeoutId = setTimeout(() => {
      rafId = requestAnimationFrame(tryScroll);
    }, 100);

    return () => {
      clearTimeout(timeoutId);
      cancelAnimationFrame(rafId);
    };
  }, [locationHash, noteId, content, scrolledRef, visibleSurface, settled]);

  return null;
}

interface NotesEditorProps {
  /** The open note was deleted or its access went: it stays on screen read-only, as last shown,
   * with the Access lost chip until the user navigates. */
  lostNote?: SerializedNote | null;
  /** The routed note failed to load in this tab's organization. */
  loadFailed?: boolean;
}

function NotesEditorInner({ lostNote = null, loadFailed = false }: NotesEditorProps) {
  const notesState = useAppSelector((state) => state.notes);
  const editorState = useAppSelector((state) => state.editor);
  const organizationId = useAppSelector((state) => state.auth.currentOrganizationId);

  const isZenMode = useAppSelector((state) => state.zenMode.isActive);

  const lost = lostNote !== null;
  const currentNoteId = lostNote?.id ?? notesState?.currentNoteId;
  const notes = notesState?.notes || {};
  const loadingNoteId = notesState?.loadingNoteId;
  const settings = editorState?.settings;
  const userSelectedMode = settings?.editorMode || "crepe";

  const currentNote = lostNote ?? (currentNoteId ? notes[currentNoteId] : null);
  const isLoadingCurrentNote = isNoteLoading(loadingNoteId ?? null, currentNoteId);
  const canvasTitleHidden = settings?.canvasTitleHidden ?? false;

  // Pass note's userRole so hook skips a fetch; UNSPECIFIED (0) falls through.
  const role = useMyContentRole(ContentType.NOTE, currentNoteId ?? "", currentNote?.userRole);

  const roleAllowsEdit = role === null ? true : roleCanEdit(role);

  const isCanvas = currentNote?.nodeType === NodeType.CANVAS;
  // A session stamps this tab's organization on the rows it stores and replays, so it starts only
  // once the note loaded here. A route to another organization's note never opens one.
  const loadedHere =
    lost ||
    (!loadFailed &&
      Boolean(currentNote) &&
      (!currentNote?.organizationId || currentNote.organizationId === organizationId));
  // Viewers attach too so read-only shares render the live Y.Text; the
  // multiplexer suppresses write frames for read-only docs.
  // A lost note keeps its session read-only, so the server's denial still settles local recovery.
  const { binding: realtimeBinding, status: liveStatus } = useNoteRealtimeSession(
    currentNoteId ?? null,
    Boolean(currentNoteId) && loadedHere && !isCanvas,
    roleAllowsEdit && !lost,
  );
  const { binding: canvasRealtimeBinding, status: canvasLiveStatus } = useCanvasRealtimeSession(
    currentNoteId ?? null,
    Boolean(currentNoteId) && loadedHere && roleAllowsEdit && isCanvas,
  );
  const realtimeStatus = lost ? "access_lost" : liveStatus;
  const canvasRealtimeStatus = lost ? "access_lost" : canvasLiveStatus;
  const initiallySynced = useInitialSync(realtimeBinding?.whenSynced);
  const activeStatus = isCanvas ? canvasRealtimeStatus : realtimeStatus;
  const { canEdit, canShare } = noteAffordances(role, lost, activeStatus);
  const editorMode = canEdit ? userSelectedMode : "readonly";

  const noteContent = currentNote?.content ?? "";
  const hashScrolledRef = useRef<string | null>(null);

  const editorContainerRef = useRef<HTMLDivElement>(null);

  const [recoveryActions, setRecoveryActions] = useState<MarkdownRecoveryActions | null>(null);
  const [editorHandle, setEditorHandle] = useState<EditorHandle | null>(null);
  const handleEditorReady = useCallback((handle: EditorHandle | null) => {
    setEditorHandle(handle);
  }, []);

  // The rich editor mounts hidden behind the read-only preview and takes over in one frame once it
  // holds the document, so opening a note never shows a blank or half-built editor.
  const [revealedDoc, setRevealedDoc] = useState<CrepeRealtimeBinding["ydoc"] | null>(null);
  const previewSlotRef = useRef<HTMLDivElement>(null);
  const liveSlotRef = useRef<HTMLDivElement>(null);
  const liveYdoc = realtimeBinding?.ydoc ?? null;
  const revealLiveEditor = useCallback(() => {
    // Keep the reader's place, including a heading deep link, across the swap.
    const from = previewSlotRef.current?.querySelector<HTMLElement>(".crepe-editor-wrapper");
    const to = liveSlotRef.current?.querySelector<HTMLElement>(".crepe-editor-wrapper");
    if (from && to) to.scrollTop = from.scrollTop;
    setRevealedDoc(liveYdoc);
  }, [liveYdoc]);
  // The preview slot exists only while the preview is on screen; scrolling the hidden live editor
  // would be lost, since the swap gives it the preview's position.
  const visibleSurface = useCallback(
    () => previewSlotRef.current ?? liveSlotRef.current ?? editorContainerRef.current,
    [],
  );

  const canvasState = useMemo(
    () => (isCanvas ? parseCanvasContent(noteContent) : null),
    [isCanvas, noteContent],
  );

  // A note listed without content is still loading it.
  const awaitingContent = isLoadingCurrentNote && !currentNote?.content;

  // Without a listed row, or for a canvas, there is nothing to draw until the note arrives.
  if (awaitingContent && (!currentNote || isCanvas)) {
    return (
      <PageLoader
        className="h-full min-h-0 bg-surface"
        message="Loading note..."
        delayMs={LOADING_SPINNER_DELAY_MS}
      />
    );
  }

  if (!currentNote) {
    return (
      <div className="flex flex-col h-full bg-surface">
        <div className="flex-1 flex flex-col items-center justify-center text-muted-foreground">
          <h3 className="text-xl font-semibold mb-2">No note selected</h3>
          <p className="text-sm">Select a note from the sidebar or create a new one</p>
        </div>
      </div>
    );
  }

  const titleBlock = <NoteTitleBlock note={currentNote} canEdit={canEdit} />;
  const compactTitleBlock = <NoteTitleBlock note={currentNote} canEdit={canEdit} compact />;
  const toolbarPinned = settings?.toolbarPinned ?? true;

  // Canvas surface has no scrolling document, so title sits above.
  if (isCanvas && canvasState) {
    return (
      <div
        className="flex flex-col h-full bg-surface"
        data-toolbar-pinned={toolbarPinned ? "true" : "false"}
      >
        {!isZenMode && (
          <EditorHeader
            note={currentNote}
            canEdit={canEdit}
            canShare={canShare}
            isCanvas
            realtimeStatus={canvasRealtimeStatus}
            realtimeAwareness={canvasRealtimeBinding?.awareness ?? null}
            realtimeWhenSynced={canvasRealtimeBinding?.whenSynced}
          />
        )}
        {!isZenMode && !canvasTitleHidden && compactTitleBlock}
        {lost && <RealtimeConnectionNotice waiting status="access_lost" />}
        <div className="flex-1 overflow-hidden">
          <ErrorBoundary fallback={renderEditorErrorFallback}>
            <CanvasEditor
              key={currentNote.id}
              canvasState={canvasState}
              readonly={!canEdit}
              contentId={currentNote.id}
              realtime={canvasRealtimeBinding ?? undefined}
            />
          </ErrorBoundary>
        </div>
      </div>
    );
  }

  const richMode = editorMode !== "markdown" && editorMode !== "readonly";
  const liveShown =
    initiallySynced && (!richMode || (liveYdoc !== null && revealedDoc === liveYdoc));
  // Until the content arrives the title keeps the place the editor gives it and only the body waits.
  const preview = awaitingContent ? (
    <div className="crepe-editor-wrapper h-full overflow-y-auto">
      {titleBlock}
      <PageLoader
        className="min-h-[40vh] bg-transparent"
        message="Loading note..."
        delayMs={LOADING_SPINNER_DELAY_MS}
      />
    </div>
  ) : (
    <ReadOnlyViewer note={currentNote} content={noteContent} titleSlot={titleBlock} />
  );

  const renderEditor = () => {
    switch (editorMode) {
      case "markdown":
        if (!initiallySynced) return preview;
        return (
          <MarkdownSplitEditor
            note={currentNote}
            onRecoveryReady={setRecoveryActions}
            titleSlot={titleBlock}
            realtime={realtimeBinding ?? undefined}
          />
        );
      case "readonly":
        if (awaitingContent && !initiallySynced) return preview;
        return (
          <ReadOnlyViewer
            note={currentNote}
            content={noteContent}
            titleSlot={titleBlock}
            realtime={initiallySynced ? (realtimeBinding ?? undefined) : undefined}
          />
        );
      default:
        // Each part keeps its slot, so the preview is not remounted when the editor mounts behind
        // it. The preview comes first so document-wide heading lookups, like the outline's, find
        // the visible copy.
        return (
          <div className="relative h-full">
            {!liveShown && (
              <div ref={previewSlotRef} className="h-full">
                {preview}
              </div>
            )}
            {initiallySynced && (
              <div
                ref={liveSlotRef}
                className={cn("h-full", !liveShown && "invisible absolute inset-0")}
              >
                <CrepeEditor
                  contentType={ContentType.NOTE}
                  contentId={currentNote.id}
                  value={noteContent}
                  enableComments={true}
                  onEditorReady={handleEditorReady}
                  onRealtimeSeeded={revealLiveEditor}
                  onRealtimeSeedFailed={revealLiveEditor}
                  headerSlot={titleBlock}
                  floatingToolbar={false}
                  realtime={realtimeBinding ?? undefined}
                />
              </div>
            )}
          </div>
        );
    }
  };

  return (
    <MarkdownRecoveryContext.Provider
      value={canEdit && editorMode === "markdown" ? recoveryActions : null}
    >
      <EditorHandleContext.Provider value={editorHandle}>
        <div
          className="flex flex-col h-full bg-surface"
          data-toolbar-pinned={toolbarPinned ? "true" : "false"}
        >
          {!isZenMode && (
            <EditorHeader
              note={currentNote}
              canEdit={canEdit}
              canShare={canShare}
              realtimeStatus={realtimeStatus}
              realtimeAwareness={realtimeBinding?.awareness ?? null}
              realtimeWhenSynced={realtimeBinding?.whenSynced}
            />
          )}
          {/* The header chip already says Connecting, so the body copy waits for a slow connect
              instead of flashing above the preview on every open. */}
          <RealtimeConnectionNotice
            key={currentNote.id}
            waiting={!liveShown || lost}
            status={realtimeStatus}
            quiet
          />
          <div ref={editorContainerRef} className="flex-1 overflow-hidden">
            <ErrorBoundary fallback={renderEditorErrorFallback}>{renderEditor()}</ErrorBoundary>
          </div>
          <HeadingHashScroll
            noteId={currentNote.id}
            content={noteContent}
            scrolledRef={hashScrolledRef}
            visibleSurface={visibleSurface}
            settled={liveShown}
          />
          {canEdit && liveShown && editorMode === "crepe" && (
            <FloatingFormattingToolbar showOnSelection={!toolbarPinned} />
          )}
        </div>
      </EditorHandleContext.Provider>
    </MarkdownRecoveryContext.Provider>
  );
}

// Reads the open note from the store, so the page's route render, which still names the previous
// note, does not re-render the whole editor.
export const NotesEditor = memo(NotesEditorInner);
