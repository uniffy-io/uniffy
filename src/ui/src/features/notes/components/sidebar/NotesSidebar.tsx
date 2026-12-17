import { memo, useState, useEffect, useCallback, useMemo, useRef } from "react";
import { useNavigate } from "react-router-dom";
import { useTreeStateSync } from "@/features/notes/hooks/useTreeStateSync";
import { useNotesTreeLoader } from "@/features/notes/hooks/useNotesTreeLoader";
import {
  CaretDown,
  CaretRight,
  CaretUp,
  LockSimple,
  UsersThree,
  Buildings,
  ArrowsClockwise,
} from "@phosphor-icons/react";
import { useAppDispatch, useAppSelector, useAppStore } from "@/app/hooks";
import {
  setCurrentNote,
  createNote,
  prefetchNote,
  deleteNote,
  updateNote,
  moveNote,
  copyNote,
} from "@/features/notes/store/notesSlice";
import { noteRecordKey } from "@/features/notes/store/noteRecords";
import {
  toggleNodeExpanded,
  expandNode,
  expandAll,
  collapseAll,
  setSelectedNode,
  renameTreeNode,
  revealTreeNote,
  refreshNotesTree,
} from "@/features/notes/store/notesTreeSlice";
import {
  countLoadingBranches,
  isWithin,
  type TreeModel,
} from "@/features/notes/store/notesTreeModel";
import {
  TREE_SECTIONS,
  accessModeForSection,
  isTreeSection,
  type TreeSection,
} from "@/features/notes/utils/notesTreeUtils";
import { NodeType } from "@uniffy/proto/notes/v1/notes_pb";
import { AccessMode } from "@uniffy/proto/common/v1/common_pb";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { useBookmarkStatuses } from "@/features/bookmarks";
import { cn } from "@/shared/utils/cn";
import { SidebarHeader } from "@/features/notes/components/sidebar/SidebarHeader";
import { TreeBranchRows } from "@/features/notes/components/sidebar/TreeNodeItem";
import { TreeNodeContextMenu } from "@/features/notes/components/sidebar/TreeNodeContextMenu";
import { TrashSection } from "@/features/notes/components/sidebar/TrashSection";
import { NoteMoveDialog } from "@/features/notes/components/sidebar/NoteMoveDialog";
import { CreateDropdown } from "@/features/notes/components/sidebar/CreateDropdown";
import { NotesSidebarSkeleton } from "@/features/notes/components/sidebar/NotesSidebarSkeleton";
import type { ActiveMenuState, MoveTarget } from "@/features/notes/components/sidebar/types";

interface SectionConfig {
  id: TreeSection;
  name: string;
  icon: typeof LockSimple;
  scope?: number;
}

const SECTIONS: SectionConfig[] = [
  { id: "personal", name: "Personal Space", icon: LockSimple, scope: AccessMode.OWNER_ONLY },
  { id: "shared", name: "Shared With Me", icon: UsersThree },
  { id: "organization", name: "Organization", icon: Buildings, scope: AccessMode.OPEN_TO_ORG },
];

/** Notes on screen: the rows of expanded sections and of expanded folders under them. */
function visibleNoteUrns(
  tree: Pick<TreeModel, "nodes" | "branches">,
  expanded: ReadonlySet<string>,
): string[] {
  const urns: string[] = [];
  const walk = (key: string) => {
    for (const id of tree.branches[key]?.childIds ?? []) {
      const node = tree.nodes[id];
      if (!node) continue;
      if (node.type !== "folder") urns.push(`urn:uniffy:content:NOTE:${id}`);
      else if (expanded.has(id)) walk(id);
    }
  };
  for (const section of TREE_SECTIONS) if (expanded.has(section)) walk(section);
  return urns;
}

function NotesSidebarInner() {
  const dispatch = useAppDispatch();
  const navigate = useNavigate();
  const store = useAppStore();

  const currentNoteId = useAppSelector((state) => state.notes.currentNoteId);
  const organizationId = useAppSelector((state) => state.auth.currentOrganizationId);
  const viewerId = useAppSelector((state) => state.auth.user?.id ?? "");
  const nodes = useAppSelector((state) => state.notesTree.nodes);
  const branches = useAppSelector((state) => state.notesTree.branches);
  const expandedNodes = useAppSelector((state) => state.notesTree.expandedNodes);
  const loading = useAppSelector(
    (state) =>
      countLoadingBranches(state.notesTree) > 0 || state.notesTree.trash.status === "loading",
  );
  const creatingNote = useAppSelector((state) => state.notes.creatingNote);
  const currentNote = useAppSelector((state) =>
    currentNoteId ? state.notes.notes[currentNoteId] : undefined,
  );
  const currentAncestors = useAppSelector((state) =>
    currentNoteId ? state.notes.ancestors[noteRecordKey(currentNoteId)] : undefined,
  );

  useNotesTreeLoader();
  useTreeStateSync();

  const treeOf = useCallback(() => store.getState().notesTree, [store]);

  // Reveal the routed note in the tree (deep link, search result, breadcrumb): place it with its
  // ancestors of its section and expand the path. Runs once per note id.
  const revealedNoteIdRef = useRef<string | null>(null);
  const [scrollTarget, setScrollTarget] = useState<string | null>(null);
  useEffect(() => {
    if (!currentNote || !currentAncestors || !viewerId) return;
    if (revealedNoteIdRef.current === currentNote.id) return;
    revealedNoteIdRef.current = currentNote.id;
    dispatch(revealTreeNote({ note: currentNote, ancestors: currentAncestors, viewerId }));
    setScrollTarget(currentNote.id);
  }, [currentNote, currentAncestors, viewerId, dispatch]);

  // Scrolls once the revealed row's branch has its page: rows that land earlier push it down.
  const scrollBranchStatus = useAppSelector((state) => {
    const node = scrollTarget ? state.notesTree.nodes[scrollTarget] : undefined;
    return node ? (state.notesTree.branches[node.parentKey]?.status ?? "idle") : "gone";
  });
  useEffect(() => {
    if (!scrollTarget || scrollBranchStatus === "idle" || scrollBranchStatus === "loading") return;
    const timer = setTimeout(() => {
      document
        .querySelector(`[data-node-id="${scrollTarget}"]`)
        ?.scrollIntoView({ behavior: "smooth", block: "center" });
      setScrollTarget(null);
    }, 50);
    return () => clearTimeout(timer);
  }, [scrollTarget, scrollBranchStatus]);

  const visibleBookmarkUrns = useMemo(
    () => visibleNoteUrns({ nodes, branches }, new Set(expandedNodes)),
    [nodes, branches, expandedNodes],
  );
  useBookmarkStatuses(visibleBookmarkUrns);

  const [editingId, setEditingId] = useState<string | null>(null);
  const [draggedNodeId, setDraggedNodeId] = useState<string | null>(null);
  const [sectionDropTarget, setSectionDropTarget] = useState<string | null>(null);
  const [activeMenu, setActiveMenu] = useState<ActiveMenuState | null>(null);
  const [moveTarget, setMoveTarget] = useState<MoveTarget | null>(null);
  const [pendingOrgMove, setPendingOrgMove] = useState<{
    noteId: string;
    targetAccessMode: number;
    targetFolderId: string | null;
  } | null>(null);

  const isExpanded = useCallback((id: string) => expandedNodes.includes(id), [expandedNodes]);

  // The access mode the tree shows a row under; a shared row counts as private to the viewer.
  const findNodeVisibility = useCallback(
    (nodeId: string): number => {
      const node = treeOf().nodes[nodeId];
      return node ? accessModeForSection(node.section) : AccessMode.OWNER_ONLY;
    },
    [treeOf],
  );

  const handleToggle = useCallback(
    (id: string) => {
      dispatch(toggleNodeExpanded(id));
    },
    [dispatch],
  );

  // NotesPage fetches the routed note and handles a failed load, as for every other route to it.
  // A note listed without content starts loading here, during the route change.
  const handleSelectNote = useCallback(
    (noteId: string) => {
      dispatch(setSelectedNode(null));
      void dispatch(prefetchNote(noteId));
      navigate(`/notes/${noteId}`);
    },
    [dispatch, navigate],
  );

  const handleNewNote = useCallback(
    async (accessMode: number = AccessMode.OWNER_ONLY) => {
      try {
        const result = await dispatch(
          createNote({
            title: "Untitled Note",
            content: "",
            accessMode,
            nodeType: NodeType.NOTE,
          }),
        ).unwrap();
        navigate(`/notes/${result.id}`);
        setEditingId(result.id);
      } catch {}
    },
    [dispatch, navigate],
  );

  const handleNewCanvas = useCallback(
    async (accessMode: number = AccessMode.OWNER_ONLY) => {
      try {
        const { createEmptyCanvas, serializeCanvas } =
          await import("@/features/notes/canvas/types");
        const result = await dispatch(
          createNote({
            title: "Untitled Canvas",
            content: serializeCanvas(createEmptyCanvas()),
            accessMode,
            nodeType: NodeType.CANVAS,
          }),
        ).unwrap();
        navigate(`/notes/${result.id}`);
        setEditingId(result.id);
      } catch {}
    },
    [dispatch, navigate],
  );

  const handleNewFolder = useCallback(
    async (accessMode: number = AccessMode.OWNER_ONLY, parentId?: string) => {
      try {
        const result = await dispatch(
          createNote({
            title: "New Folder",
            content: "",
            accessMode,
            nodeType: NodeType.FOLDER,
            parentId,
          }),
        ).unwrap();
        setEditingId(result.id);
      } catch {}
    },
    [dispatch],
  );

  const handleCreateSubfolder = useCallback(
    async (parentId: string) => {
      dispatch(expandNode(parentId));
      await handleNewFolder(findNodeVisibility(parentId), parentId);
    },
    [dispatch, findNodeVisibility, handleNewFolder],
  );

  const handleCreateNoteInFolder = useCallback(
    async (parentId: string) => {
      dispatch(expandNode(parentId));
      try {
        const result = await dispatch(
          createNote({
            title: "Untitled Note",
            content: "",
            accessMode: findNodeVisibility(parentId),
            nodeType: NodeType.NOTE,
            parentId,
          }),
        ).unwrap();
        navigate(`/notes/${result.id}`);
        setEditingId(result.id);
      } catch {}
    },
    [dispatch, findNodeVisibility, navigate],
  );

  const handleCreateCanvasInFolder = useCallback(
    async (parentId: string) => {
      dispatch(expandNode(parentId));
      try {
        const { createEmptyCanvas, serializeCanvas } =
          await import("@/features/notes/canvas/types");
        const result = await dispatch(
          createNote({
            title: "Untitled Canvas",
            content: serializeCanvas(createEmptyCanvas()),
            accessMode: findNodeVisibility(parentId),
            nodeType: NodeType.CANVAS,
            parentId,
          }),
        ).unwrap();
        navigate(`/notes/${result.id}`);
        setEditingId(result.id);
      } catch {}
    },
    [dispatch, findNodeVisibility, navigate],
  );

  const handleRename = useCallback(
    async (nodeId: string, newTitle: string) => {
      if (!organizationId) return;
      const previousTitle = treeOf().nodes[nodeId]?.title;
      dispatch(renameTreeNode({ nodeId, title: newTitle }));
      try {
        await dispatch(updateNote({ noteId: nodeId, title: newTitle })).unwrap();
      } catch {
        if (previousTitle !== undefined) {
          dispatch(renameTreeNode({ nodeId, title: previousTitle }));
        }
      }
    },
    [dispatch, organizationId, treeOf],
  );

  const handleDelete = useCallback(
    async (noteId: string) => {
      try {
        await dispatch(deleteNote({ noteId })).unwrap();
        if (store.getState().notes.currentNoteId === noteId) {
          dispatch(setCurrentNote(null));
        }
      } catch {}
    },
    [dispatch, store],
  );

  const handleCopy = useCallback(
    async (noteId: string) => {
      const node = treeOf().nodes[noteId];
      const title = node ? `Copy of ${node.title}` : "Copy";

      try {
        const result = await dispatch(
          copyNote({
            noteId,
            targetAccessMode: findNodeVisibility(noteId),
            title,
          }),
        ).unwrap();
        navigate(`/notes/${result.id}`);
      } catch {}
    },
    [findNodeVisibility, treeOf, dispatch, navigate],
  );

  const handleOpenMoveDialog = useCallback(
    (nodeId: string) => {
      const node = treeOf().nodes[nodeId];
      setMoveTarget({
        noteId: nodeId,
        noteTitle: node?.title ?? "Note",
        currentAccessMode: findNodeVisibility(nodeId),
        currentParentId: node && !isTreeSection(node.parentKey) ? node.parentKey : null,
      });
    },
    [findNodeVisibility, treeOf],
  );

  // Moving between spaces changes the access mode, then the parent; each step patches the tree.
  const moveInto = useCallback(
    async (noteId: string, targetAccessMode: number, targetFolderId: string | null) => {
      try {
        if (findNodeVisibility(noteId) !== targetAccessMode) {
          await dispatch(moveNote({ noteId, targetAccessMode })).unwrap();
        }
        await dispatch(updateNote({ noteId, parentId: targetFolderId ?? "" })).unwrap();
      } catch {}
    },
    [dispatch, findNodeVisibility],
  );

  const handleDrop = useCallback(
    async (targetFolderId: string, droppedNodeId: string) => {
      if (!organizationId) return;
      const targetFolderVisibility = findNodeVisibility(targetFolderId);
      if (
        targetFolderVisibility === AccessMode.OPEN_TO_ORG &&
        findNodeVisibility(droppedNodeId) !== AccessMode.OPEN_TO_ORG
      ) {
        setPendingOrgMove({
          noteId: droppedNodeId,
          targetAccessMode: targetFolderVisibility,
          targetFolderId,
        });
        return;
      }
      await moveInto(droppedNodeId, targetFolderVisibility, targetFolderId);
    },
    [organizationId, findNodeVisibility, moveInto],
  );

  const handleDropOnSection = useCallback(
    async (targetAccessMode: number, droppedNodeId: string) => {
      if (!organizationId) return;
      if (
        targetAccessMode === AccessMode.OPEN_TO_ORG &&
        findNodeVisibility(droppedNodeId) !== AccessMode.OPEN_TO_ORG
      ) {
        setPendingOrgMove({
          noteId: droppedNodeId,
          targetAccessMode,
          targetFolderId: null,
        });
        return;
      }
      await moveInto(droppedNodeId, targetAccessMode, null);
    },
    [organizationId, findNodeVisibility, moveInto],
  );

  const handleOrgMoveConfirm = useCallback(async () => {
    if (!pendingOrgMove || !organizationId) return;
    const { noteId, targetAccessMode, targetFolderId } = pendingOrgMove;
    // moveInto settles its own failures, so the dialog always closes.
    await moveInto(noteId, targetAccessMode, targetFolderId);
    setPendingOrgMove(null);
  }, [pendingOrgMove, organizationId, moveInto]);

  const handleOpenMenu = useCallback(
    (
      nodeId: string,
      nodeType: "note" | "folder" | "canvas",
      position: { x: number; y: number },
    ) => {
      setActiveMenu({ nodeId, nodeType, position });
    },
    [],
  );

  const handleCloseMenu = useCallback(() => {
    setActiveMenu(null);
  }, []);

  const handleMenuRename = useCallback((nodeId: string) => {
    setEditingId(nodeId);
  }, []);

  const treeActions = useMemo(
    () => ({
      onToggle: handleToggle,
      onSelect: handleSelectNote,
      onRename: handleRename,
      onDelete: handleDelete,
    }),
    [handleToggle, handleSelectNote, handleRename, handleDelete],
  );

  const canDropOn = useCallback(
    (targetNodeId: string) =>
      draggedNodeId !== null && !isWithin(treeOf(), targetNodeId, draggedNodeId),
    [draggedNodeId, treeOf],
  );

  const treeDrag = useMemo(
    () => ({
      draggedNodeId,
      canDropOn,
      onDrop: handleDrop,
      onDragStart: (nodeId: string) => setDraggedNodeId(nodeId),
      onDragEnd: () => setDraggedNodeId(null),
    }),
    [draggedNodeId, canDropOn, handleDrop],
  );

  const treeEditing = useMemo(
    () => ({
      editingId,
      onStartEdit: setEditingId,
      onCancelEdit: () => setEditingId(null),
    }),
    [editingId],
  );

  const handleRefresh = useCallback(() => {
    dispatch(refreshNotesTree());
  }, [dispatch]);

  const nothingLoaded = TREE_SECTIONS.every(
    (section) => !branches[section] || branches[section].status !== "loaded",
  );

  const renderSection = (config: SectionConfig) => {
    const sectionExpanded = isExpanded(config.id);
    const SectionIcon = config.icon;
    const canDropOnSection = config.scope && draggedNodeId;
    const isDropTarget = sectionDropTarget === config.id;

    return (
      <div key={config.id}>
        <div
          onClick={() => handleToggle(config.id)}
          onDragOver={(e) => {
            if (canDropOnSection) {
              e.preventDefault();
              setSectionDropTarget(config.id);
            }
          }}
          onDragLeave={() => setSectionDropTarget(null)}
          onDrop={(e) => {
            e.preventDefault();
            setSectionDropTarget(null);
            if (canDropOnSection && draggedNodeId && config.scope) {
              handleDropOnSection(config.scope, draggedNodeId);
            }
          }}
          className={cn(
            "w-full flex items-center gap-2 px-2 py-2 text-sm rounded-md hover:bg-muted/60 transition-colors text-left group cursor-pointer",
            isDropTarget && "bg-primary/10 ring-2 ring-primary",
          )}
        >
          {sectionExpanded ? (
            <CaretDown size={16} weight="bold" className="text-muted-foreground" />
          ) : (
            <CaretRight size={16} weight="bold" className="text-muted-foreground" />
          )}
          <SectionIcon size={16} weight="duotone" className="text-muted-foreground" />
          <span className="flex-1">{config.name}</span>
          {config.scope && (
            <span className="opacity-0 group-hover:opacity-100 transition-all shrink-0 flex items-center">
              <CreateDropdown
                compact
                onCreateNote={() => handleNewNote(config.scope)}
                onCreateCanvas={() => handleNewCanvas(config.scope)}
                onCreateFolder={() => handleNewFolder(config.scope)}
              />
            </span>
          )}
        </div>

        {sectionExpanded && (
          <div className="ml-4 pl-2 border-l border-border space-y-0.5 mt-0.5">
            <TreeBranchRows
              branchKey={config.id}
              actions={treeActions}
              drag={treeDrag}
              editing={treeEditing}
              onOpenMenu={handleOpenMenu}
              onCreateNote={handleCreateNoteInFolder}
              onCreateCanvas={handleCreateCanvasInFolder}
              onCreateFolder={handleCreateSubfolder}
            />
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="flex flex-col h-full">
      <SidebarHeader
        onCreateNote={() => handleNewNote()}
        onCreateCanvas={() => handleNewCanvas()}
        onCreateFolder={() => handleNewFolder()}
        creatingNote={creatingNote}
      />

      <div className="flex-1 overflow-y-auto px-3 py-2">
        <nav className="space-y-0.5">
          <div className="flex items-center gap-0.5 mb-1">
            <button
              onClick={() => dispatch(expandAll())}
              className="p-1 rounded-md bg-transparent hover:bg-muted transition-colors"
              title="Expand loaded folders"
            >
              <CaretDown size={14} weight="bold" className="text-muted-foreground" />
            </button>
            <button
              onClick={() => dispatch(collapseAll())}
              className="p-1 rounded-md bg-transparent hover:bg-muted transition-colors"
              title="Collapse all"
            >
              <CaretUp size={14} weight="bold" className="text-muted-foreground" />
            </button>
            <button
              onClick={handleRefresh}
              disabled={loading}
              className="p-1 rounded-md bg-transparent hover:bg-muted transition-colors disabled:opacity-50"
              title="Refresh"
            >
              <ArrowsClockwise
                size={14}
                weight="bold"
                className={`text-muted-foreground ${loading ? "animate-spin" : ""}`}
              />
            </button>
          </div>
          {loading && nothingLoaded ? <NotesSidebarSkeleton /> : <>{SECTIONS.map(renderSection)}</>}
          <TrashSection currentNoteId={currentNoteId} onSelectNote={handleSelectNote} />
        </nav>
      </div>

      <ConfirmDialog
        isOpen={pendingOrgMove !== null}
        onClose={() => setPendingOrgMove(null)}
        onConfirm={handleOrgMoveConfirm}
        title="Move to Organization"
        message="Moving this note to Organization will make it visible to all organization members. Any content referenced within (attached files, mentioned notes, inline media) will also become visible to the organization."
        confirmLabel="Move to Organization"
        cancelLabel="Cancel"
        variant="warning"
      />

      {activeMenu && (
        <TreeNodeContextMenu
          menu={activeMenu}
          onClose={handleCloseMenu}
          onRename={handleMenuRename}
          onDelete={handleDelete}
          onCopy={handleCopy}
          onMove={handleOpenMoveDialog}
        />
      )}

      {moveTarget && <NoteMoveDialog target={moveTarget} onClose={() => setMoveTarget(null)} />}
    </div>
  );
}

// Takes no props, so a page re-render for a notes change it does not read skips the whole tree.
export const NotesSidebar = memo(NotesSidebarInner);
