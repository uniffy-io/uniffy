import { useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import {
  CircleNotch,
  Folder,
  FolderPlus,
  FilePlus,
  PresentationChart,
} from "@phosphor-icons/react";
import { useAppSelector, useAppDispatch } from "@/app/hooks";
import { NoteBreadcrumbs } from "@/features/notes/components/NoteBreadcrumbs";
import { buildBreadcrumbs } from "@/features/notes/utils/notesTreeUtils";
import { renderNoteIcon } from "@/features/notes/utils/noteIcons";
import { noteRecordKey } from "@/features/notes/store/noteRecords";
import { createNote, fetchFolderChildren } from "@/features/notes/store/notesThunks";
import type { SerializedNote } from "@/features/notes/store/notesThunks";
import { NodeType } from "@uniffy/proto/notes/v1/notes_pb";
import { ContentType } from "@uniffy/proto/common/v1/common_pb";
import { useMyContentRole } from "@/features/permissions";
import { roleCanEdit } from "@/shared/utils/contentRoles";
import { formatProtoDate } from "@/shared/utils/dateFormatting";
import { cn } from "@/shared/utils/cn";

function plural(count: number, capped: boolean, noun: string): string {
  const shown = capped ? `${count.toLocaleString()}+` : count.toLocaleString();
  return `${shown} ${noun}${count !== 1 || capped ? "s" : ""}`;
}

function ChildIcon({ child }: { child: SerializedNote }) {
  if (child.nodeType === NodeType.FOLDER) {
    return <Folder size={18} weight="duotone" className="text-muted-foreground" />;
  }
  if (child.nodeType === NodeType.CANVAS) {
    return <PresentationChart size={18} weight="duotone" className="text-muted-foreground" />;
  }
  return renderNoteIcon(child.icon, "h-[18px] w-[18px] text-muted-foreground");
}

export function NoteFolderView() {
  const dispatch = useAppDispatch();
  const navigate = useNavigate();
  const notesState = useAppSelector((state) => state.notes);
  const [isCreating, setIsCreating] = useState(false);

  const currentNoteId = notesState?.currentNoteId;
  const notes = useMemo(() => notesState?.notes ?? {}, [notesState?.notes]);
  const note = currentNoteId ? notes[currentNoteId] : null;

  const role = useMyContentRole(ContentType.NOTE, currentNoteId ?? "", note?.userRole);
  const canEdit = role === null ? true : roleCanEdit(role);
  const listing = useAppSelector((state) =>
    currentNoteId ? state.notes.folderChildren[noteRecordKey(currentNoteId)] : undefined,
  );
  const ancestors = useAppSelector((state) =>
    currentNoteId ? state.notes.ancestors[noteRecordKey(currentNoteId)] : undefined,
  );

  // Every open reads the first page again, so children added elsewhere show up.
  useEffect(() => {
    if (currentNoteId) void dispatch(fetchFolderChildren({ folderId: currentNoteId }));
  }, [currentNoteId, dispatch]);

  const children = useMemo(
    () =>
      (listing?.ids ?? [])
        .map((id) => notes[id])
        .filter((child): child is SerializedNote => Boolean(child) && !child.isDeleted),
    [listing, notes],
  );

  const breadcrumb = useMemo(
    () => (note ? buildBreadcrumbs(ancestors, note) : []),
    [ancestors, note],
  );

  if (!note) {
    return null;
  }

  const totalCount = listing?.totalCount ?? children.length;
  const folderCount =
    listing?.folderCount ?? children.filter((c) => c.nodeType === NodeType.FOLDER).length;
  const noteCount = Math.max(0, totalCount - folderCount);
  const capped = listing?.countsCapped ?? false;
  const loadingFirstPage = !listing?.loaded;

  const handleCreate = async (nodeType: NodeType) => {
    if (isCreating) return;
    setIsCreating(true);
    try {
      const created = await dispatch(
        createNote({
          title: nodeType === NodeType.FOLDER ? "New Folder" : "Untitled Note",
          content: "",
          parentId: note.id,
          nodeType,
        }),
      ).unwrap();
      navigate(`/notes/${created.id}`);
    } catch {
      // errorToastMiddleware surfaces the failure
    } finally {
      setIsCreating(false);
    }
  };

  // A capped count is a floor on the total, so the split between folders and notes is unknown.
  const summary = capped
    ? plural(totalCount, true, "item")
    : [
        folderCount > 0 ? plural(folderCount, false, "folder") : null,
        noteCount > 0 ? plural(noteCount, false, "note") : null,
      ]
        .filter(Boolean)
        .join(" · ");

  return (
    <div className="flex flex-col h-full bg-card">
      <div className="border-b border-border px-4 py-2">
        <NoteBreadcrumbs items={breadcrumb} />
      </div>
      <div className="flex-1 overflow-y-auto">
        <div className="w-full max-w-4xl mx-auto px-6 lg:px-12 pt-8">
          <div className="flex items-center gap-3">
            <Folder size={28} weight="duotone" className="text-muted-foreground shrink-0" />
            <h1 className="text-3xl font-bold text-foreground truncate">{note.title}</h1>
          </div>

          <div className="mt-6 border-t border-border/50 pt-4">
            <div className="flex items-center justify-between mb-2">
              <span className="text-xs text-muted-foreground">
                {loadingFirstPage ? "" : summary || "Empty folder"}
              </span>
              {canEdit && (
                <div className="flex items-center gap-1.5">
                  <button
                    onClick={() => handleCreate(NodeType.NOTE)}
                    disabled={isCreating}
                    className={cn(
                      "flex items-center gap-1.5 px-2.5 py-1.5 rounded-md text-xs font-medium",
                      "text-muted-foreground hover:text-foreground hover:bg-muted transition-colors",
                    )}
                  >
                    <FilePlus size={14} weight="bold" />
                    New note
                  </button>
                  <button
                    onClick={() => handleCreate(NodeType.FOLDER)}
                    disabled={isCreating}
                    className={cn(
                      "flex items-center gap-1.5 px-2.5 py-1.5 rounded-md text-xs font-medium",
                      "text-muted-foreground hover:text-foreground hover:bg-muted transition-colors",
                    )}
                  >
                    <FolderPlus size={14} weight="bold" />
                    New folder
                  </button>
                </div>
              )}
            </div>

            {loadingFirstPage && children.length === 0 ? (
              <div className="flex items-center justify-center py-16 text-muted-foreground">
                <CircleNotch size={20} className="animate-spin" />
              </div>
            ) : children.length === 0 ? (
              <div className="flex flex-col items-center justify-center py-16 text-muted-foreground">
                <Folder size={32} weight="duotone" className="opacity-40 mb-3" />
                <p className="text-sm">This folder is empty</p>
                {canEdit && (
                  <p className="text-xs mt-1 opacity-60">Create a note or folder to get started</p>
                )}
              </div>
            ) : (
              <ul className="pb-10">
                {children.map((child) => (
                  <li key={child.id}>
                    <button
                      onClick={() => navigate(`/notes/${child.id}`)}
                      className={cn(
                        "w-full flex items-center gap-3 px-3 py-2.5 rounded-lg text-left",
                        "hover:bg-muted/50 transition-colors group",
                      )}
                    >
                      <span className="grid place-items-center w-8 h-8 rounded-md bg-muted/60 shrink-0">
                        <ChildIcon child={child} />
                      </span>
                      <span className="flex-1 min-w-0 text-sm font-medium text-foreground/80 group-hover:text-foreground truncate">
                        {child.title}
                      </span>
                      <span className="text-xs text-subtle-foreground shrink-0 hidden sm:inline">
                        {formatProtoDate(child.updatedAt)}
                      </span>
                    </button>
                  </li>
                ))}
                {listing?.nextCursor && (
                  <li>
                    <button
                      type="button"
                      disabled={listing.loading}
                      onClick={() =>
                        void dispatch(fetchFolderChildren({ folderId: note.id, more: true }))
                      }
                      className="w-full flex items-center gap-2 px-3 py-2.5 rounded-lg text-left text-sm text-muted-foreground hover:text-foreground hover:bg-muted/50 transition-colors disabled:opacity-60 focus-ring"
                    >
                      {listing.loading && <CircleNotch size={14} className="animate-spin" />}
                      Show more
                    </button>
                  </li>
                )}
              </ul>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
