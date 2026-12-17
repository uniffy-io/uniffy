import { useState, useCallback, useEffect } from "react";
import {
  CaretDown,
  CaretRight,
  FileText,
  Trash,
  ArrowsClockwise,
  ArrowUUpLeft,
  CircleNotch,
} from "@phosphor-icons/react";
import { useAppDispatch, useAppSelector, useAppStore } from "@/app/hooks";
import { setCurrentNote, restoreNote } from "@/features/notes/store/notesSlice";
import { emptyNotesTrash } from "@/features/notes/store/notesThunks";
import { loadTrashPage } from "@/features/notes/store/notesTreeThunks";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";

interface TrashSectionProps {
  currentNoteId: string | null;
  onSelectNote: (noteId: string) => void;
}

function formatTrashCount(count: number, capped: boolean): string {
  return capped ? `${count.toLocaleString()}+` : count.toLocaleString();
}

/** The sidebar trash: loads its first page with a capped count when opened, restores and empties. */
export function TrashSection({ currentNoteId, onSelectNote }: TrashSectionProps) {
  const dispatch = useAppDispatch();
  const store = useAppStore();
  const trash = useAppSelector((state) => state.notesTree.trash);
  const [showTrash, setShowTrash] = useState(false);
  const [emptyingTrash, setEmptyingTrash] = useState(false);
  const [showEmptyTrashConfirm, setShowEmptyTrashConfirm] = useState(false);
  const [restoringNoteId, setRestoringNoteId] = useState<string | null>(null);

  const needsLoad = trash.status === "idle" || (trash.stale && trash.status === "loaded");
  useEffect(() => {
    if (showTrash && needsLoad) void dispatch(loadTrashPage());
  }, [showTrash, needsLoad, dispatch]);

  const handleEmptyTrashClick = useCallback(async () => {
    const current = store.getState().notesTree.trash;
    if (current.totalCount === null || current.stale) {
      // The confirmation names how many items go, so the count loads first.
      const loaded = await dispatch(loadTrashPage());
      if (!loadTrashPage.fulfilled.match(loaded)) return;
    }
    if (store.getState().notesTree.trash.totalCount !== 0) setShowEmptyTrashConfirm(true);
  }, [dispatch, store]);

  const handleEmptyTrashConfirm = useCallback(async () => {
    try {
      setEmptyingTrash(true);
      const trashedIds = new Set(store.getState().notesTree.trash.ids);
      await dispatch(emptyNotesTrash()).unwrap();
      const openId = store.getState().notes.currentNoteId;
      if (openId && (trashedIds.has(openId) || store.getState().notes.notes[openId]?.isDeleted)) {
        dispatch(setCurrentNote(null));
      }
    } catch {
      // errorToastMiddleware surfaces the failure.
    } finally {
      setEmptyingTrash(false);
      setShowEmptyTrashConfirm(false);
    }
  }, [dispatch, store]);

  const handleRestore = useCallback(
    async (noteId: string, e: React.MouseEvent) => {
      e.stopPropagation();
      try {
        setRestoringNoteId(noteId);
        await dispatch(restoreNote(noteId)).unwrap();
      } catch {
      } finally {
        setRestoringNoteId(null);
      }
    },
    [dispatch],
  );

  // A deletion since the last load makes the count stale until the trash loads again.
  const isEmpty =
    trash.status === "loaded" && !trash.stale && trash.totalCount === 0 && trash.ids.length === 0;
  const countLabel =
    trash.totalCount !== null && trash.totalCount > 0 && !trash.stale
      ? formatTrashCount(trash.totalCount, trash.countsCapped)
      : null;

  return (
    <div className="mt-2 pt-2 border-t border-border">
      <div className="flex items-center gap-1">
        <button
          onClick={() => setShowTrash(!showTrash)}
          className="flex-1 flex items-center gap-2 px-2 py-2 text-sm rounded-md hover:bg-muted/60 transition-colors text-left"
        >
          {showTrash ? (
            <CaretDown size={16} weight="bold" className="text-muted-foreground" />
          ) : (
            <CaretRight size={16} weight="bold" className="text-muted-foreground" />
          )}
          <Trash size={16} weight="duotone" className="text-muted-foreground" />
          <span className="flex-1">Trash</span>
          {countLabel && <span className="text-xs text-subtle-foreground">{countLabel}</span>}
        </button>
        {!isEmpty && (
          <button
            onClick={() => void handleEmptyTrashClick()}
            disabled={emptyingTrash || trash.status === "loading"}
            className="px-2 py-1.5 text-xs rounded-md hover:bg-destructive/10 hover:text-destructive transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
            title="Empty trash"
          >
            {emptyingTrash ? "Emptying..." : "Empty"}
          </button>
        )}
      </div>

      {showTrash && (
        <div className="ml-4 pl-2 border-l border-border space-y-0.5 mt-0.5">
          {trash.ids.map((id) => {
            const item = trash.items[id];
            return (
              <div
                key={id}
                onClick={() => onSelectNote(id)}
                className={`group w-full flex items-center gap-2 px-2 py-1.5 text-sm rounded-md hover:bg-muted/60 transition-colors text-left opacity-60 cursor-pointer ${
                  currentNoteId === id ? "bg-accent text-accent-foreground" : ""
                }`}
              >
                <FileText
                  size={16}
                  weight="duotone"
                  className="text-muted-foreground flex-shrink-0"
                />
                <span className="truncate flex-1">{item.title}</span>
                <button
                  onClick={(e) => handleRestore(id, e)}
                  disabled={restoringNoteId === id}
                  className="opacity-0 group-hover:opacity-100 p-1 rounded hover:bg-primary/10 hover:text-primary transition-all disabled:opacity-50"
                  title="Restore"
                >
                  {restoringNoteId === id ? (
                    <ArrowsClockwise size={14} weight="bold" className="animate-spin" />
                  ) : (
                    <ArrowUUpLeft size={14} weight="bold" />
                  )}
                </button>
              </div>
            );
          })}
          {trash.status === "loading" && trash.ids.length === 0 && (
            <div className="flex items-center gap-2 px-2 py-1.5 text-xs text-muted-foreground">
              <CircleNotch size={12} className="animate-spin" />
              Loading
            </div>
          )}
          {isEmpty && (
            <div className="px-2 py-1.5 text-xs text-muted-foreground">Trash is empty</div>
          )}
          {trash.status === "error" && (
            <button
              type="button"
              onClick={() => void dispatch(loadTrashPage())}
              className="w-full px-2 py-1.5 text-left text-xs text-muted-foreground hover:text-foreground rounded-md hover:bg-muted/60 focus-ring"
            >
              Could not load. Retry
            </button>
          )}
          {trash.nextCursor && (
            <button
              type="button"
              disabled={trash.status === "loading"}
              onClick={() => void dispatch(loadTrashPage({ more: true }))}
              className="w-full flex items-center gap-2 px-2 py-1.5 text-left text-xs text-muted-foreground hover:text-foreground rounded-md hover:bg-muted/60 disabled:opacity-60 focus-ring"
            >
              {trash.status === "loading" && <CircleNotch size={12} className="animate-spin" />}
              Show more
            </button>
          )}
        </div>
      )}

      <ConfirmDialog
        isOpen={showEmptyTrashConfirm}
        onClose={() => setShowEmptyTrashConfirm(false)}
        onConfirm={handleEmptyTrashConfirm}
        title="Empty trash"
        message={
          <>
            Permanently delete{" "}
            <span className="font-medium text-foreground">
              {formatTrashCount(trash.totalCount ?? 0, trash.countsCapped)} item
              {trash.totalCount !== 1 ? "s" : ""}
            </span>{" "}
            from the trash? This frees up space, but the items cannot be recovered.
          </>
        }
        confirmLabel="Delete permanently"
        loading={emptyingTrash}
      />
    </div>
  );
}
