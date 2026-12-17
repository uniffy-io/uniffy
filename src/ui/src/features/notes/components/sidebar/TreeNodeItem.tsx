import { memo, useState, useRef, useEffect, useCallback } from "react";
import {
  CaretDown,
  CaretRight,
  Folder,
  BookmarkSimple as BookmarkSimpleIcon,
  SelectionAll,
  DotsThree,
  CircleNotch,
} from "@phosphor-icons/react";
import { useAppDispatch, useAppSelector } from "@/app/hooks";
import { Input } from "@/components/ui/input";
import { useIsBookmarked } from "@/features/bookmarks";
import { renderNoteIcon } from "@/features/notes/utils/noteIcons";
import { CreateDropdown } from "@/features/notes/components/sidebar/CreateDropdown";
import { loadTreeBranch } from "@/features/notes/store/notesTreeThunks";
import { isTreeSection } from "@/features/notes/utils/notesTreeUtils";
import { cn } from "@/shared/utils/cn";
import type {
  TreeNodeActions,
  TreeNodeDragState,
  EditingState,
} from "@/features/notes/components/sidebar/types";

interface TreeRowCallbacks {
  actions: TreeNodeActions;
  drag: TreeNodeDragState;
  editing: EditingState;
  onOpenMenu: (
    nodeId: string,
    nodeType: "note" | "folder" | "canvas",
    position: { x: number; y: number },
  ) => void;
  onCreateNote: (parentId: string) => void;
  onCreateCanvas: (parentId: string) => void;
  onCreateFolder: (parentId: string) => void;
}

interface TreeNodeItemProps extends TreeRowCallbacks {
  nodeId: string;
}

const rowClass =
  "w-full flex items-center gap-2 px-2 py-1.5 text-sm rounded-md hover:bg-muted/60 transition-colors text-left group cursor-pointer";

function TreeNodeItemInner({
  nodeId,
  actions,
  drag,
  editing,
  onOpenMenu,
  onCreateNote,
  onCreateCanvas,
  onCreateFolder,
}: TreeNodeItemProps) {
  const node = useAppSelector((state) => state.notesTree.nodes[nodeId]);
  const isExpanded = useAppSelector((state) => state.notesTree.expandedNodes.includes(nodeId));
  const isSelected = useAppSelector(
    (state) => state.notes.currentNoteId === nodeId || state.notesTree.selectedNodeId === nodeId,
  );
  const inputRef = useRef<HTMLInputElement>(null);
  const menuButtonRef = useRef<HTMLButtonElement>(null);
  const [editValue, setEditValue] = useState(node?.title ?? "");
  const [isDragOver, setIsDragOver] = useState(false);
  const isEditing = editing.editingId === nodeId;
  const isDragging = drag.draggedNodeId === nodeId;
  const isBookmarked = useIsBookmarked(node ? `urn:uniffy:content:NOTE:${nodeId}` : "");

  useEffect(() => {
    if (isEditing && inputRef.current) {
      inputRef.current.focus();
      inputRef.current.select();
      setEditValue(node?.title ?? "");
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- intentionally only run when isEditing changes
  }, [isEditing]);

  const title = node?.title ?? "";
  const handleSubmitRename = useCallback(() => {
    if (editValue.trim() && editValue !== title) {
      actions.onRename(nodeId, editValue.trim());
    }
    editing.onCancelEdit();
  }, [editValue, title, nodeId, actions, editing]);

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      if (e.key === "Enter") {
        handleSubmitRename();
      } else if (e.key === "Escape") {
        setEditValue(title);
        editing.onCancelEdit();
      }
    },
    [handleSubmitRename, title, editing],
  );

  const nodeType = node?.type ?? "note";
  const handleMenuClick = useCallback(
    (e: React.MouseEvent) => {
      e.stopPropagation();
      const rect = menuButtonRef.current?.getBoundingClientRect();
      if (!rect) return;

      const menuWidth = 180;
      const menuHeight = 200;
      const x = rect.right + menuWidth > window.innerWidth ? rect.left - menuWidth : rect.right;
      const y = rect.bottom + menuHeight > window.innerHeight ? rect.top - menuHeight : rect.bottom;

      onOpenMenu(nodeId, nodeType, { x, y });
    },
    [nodeId, nodeType, onOpenMenu],
  );

  if (!node) return null;
  const isFolder = node.type === "folder";

  const renderEditInput = () => (
    <Input
      ref={inputRef}
      type="text"
      value={editValue}
      onChange={(e) => setEditValue(e.target.value)}
      onBlur={handleSubmitRename}
      onKeyDown={handleKeyDown}
      onClick={(e) => e.stopPropagation()}
      className="h-auto flex-1 rounded px-1 py-0.5"
    />
  );

  const renderHoverActions = () => (
    <div className="flex items-center gap-0.5 opacity-0 group-hover:opacity-100 transition-all shrink-0">
      {isFolder && (
        <CreateDropdown
          compact
          onCreateNote={() => onCreateNote(nodeId)}
          onCreateCanvas={() => onCreateCanvas(nodeId)}
          onCreateFolder={() => onCreateFolder(nodeId)}
        />
      )}
      <button
        ref={menuButtonRef}
        onClick={handleMenuClick}
        className="p-0.5 rounded hover:bg-muted cursor-pointer opacity-0 group-hover:opacity-100 transition-all shrink-0"
        title="Actions"
      >
        <DotsThree size={16} weight="bold" className="text-muted-foreground" />
      </button>
    </div>
  );

  if (isFolder) {
    return (
      <div data-node-id={nodeId}>
        <div
          draggable={!isEditing}
          onDragStart={(e) => {
            e.stopPropagation();
            drag.onDragStart(nodeId);
          }}
          onDragEnd={drag.onDragEnd}
          className={cn(
            rowClass,
            isDragOver && "bg-primary/10 ring-2 ring-primary",
            isDragging && "opacity-50",
            isSelected && "bg-muted text-foreground font-medium",
          )}
          onClick={() => {
            if (isEditing) return;
            actions.onSelect(nodeId);
            if (!isExpanded) {
              actions.onToggle(nodeId);
            }
          }}
          onDragOver={(e) => {
            if (drag.canDropOn(nodeId)) {
              e.preventDefault();
              setIsDragOver(true);
            }
          }}
          onDragLeave={() => setIsDragOver(false)}
          onDrop={(e) => {
            e.preventDefault();
            e.stopPropagation();
            setIsDragOver(false);
            if (drag.draggedNodeId && drag.canDropOn(nodeId)) {
              drag.onDrop(nodeId, drag.draggedNodeId);
            }
          }}
        >
          <button
            onClick={(e) => {
              e.stopPropagation();
              actions.onToggle(nodeId);
            }}
            className="flex items-center"
          >
            {isExpanded ? (
              <CaretDown size={14} weight="bold" className="text-muted-foreground" />
            ) : (
              <CaretRight size={14} weight="bold" className="text-muted-foreground" />
            )}
          </button>
          <Folder size={16} weight="duotone" className="text-muted-foreground shrink-0" />
          {isEditing ? (
            renderEditInput()
          ) : (
            <span
              className="flex-1 truncate cursor-pointer"
              onDoubleClick={() => editing.onStartEdit(nodeId)}
            >
              {node.title}
            </span>
          )}
          {renderHoverActions()}
        </div>
        {isExpanded && node.hasChildren && (
          <div className="ml-3 pl-2 border-l border-border space-y-0.5 mt-0.5">
            <TreeBranchRows
              branchKey={nodeId}
              actions={actions}
              drag={drag}
              editing={editing}
              onOpenMenu={onOpenMenu}
              onCreateNote={onCreateNote}
              onCreateCanvas={onCreateCanvas}
              onCreateFolder={onCreateFolder}
            />
          </div>
        )}
      </div>
    );
  }

  return (
    <div
      data-node-id={nodeId}
      draggable={!isEditing}
      onDragStart={(e) => {
        e.stopPropagation();
        drag.onDragStart(nodeId);
      }}
      onDragEnd={drag.onDragEnd}
      className={cn(
        rowClass,
        isSelected && "bg-muted text-foreground font-medium",
        isDragging && "opacity-50",
      )}
      onClick={() => actions.onSelect(nodeId)}
    >
      {node.type === "canvas" ? (
        <SelectionAll size={16} weight="duotone" className="text-muted-foreground shrink-0" />
      ) : (
        renderNoteIcon(node.icon, "h-4 w-4 text-muted-foreground shrink-0")
      )}
      {isBookmarked && (
        <BookmarkSimpleIcon size={12} weight="fill" className="text-primary shrink-0" />
      )}
      {isEditing ? (
        renderEditInput()
      ) : (
        <span
          className="flex-1 truncate"
          onDoubleClick={(e) => {
            e.stopPropagation();
            editing.onStartEdit(nodeId);
          }}
        >
          {node.title}
        </span>
      )}
      {renderHoverActions()}
    </div>
  );
}

export const TreeNodeItem = memo(TreeNodeItemInner);

interface TreeBranchRowsProps extends TreeRowCallbacks {
  branchKey: string;
}

/** The loaded rows of a section or folder, with its loading, failure and next page rows. */
function TreeBranchRowsInner({ branchKey, ...callbacks }: TreeBranchRowsProps) {
  const dispatch = useAppDispatch();
  const branch = useAppSelector((state) => state.notesTree.branches[branchKey]);
  const status = branch?.status ?? "idle";
  const childIds = branch?.childIds ?? [];
  const waiting = status === "idle" || status === "loading";

  return (
    <>
      {childIds.map((childId) => (
        <TreeNodeItem key={childId} nodeId={childId} {...callbacks} />
      ))}
      {waiting && childIds.length === 0 && (
        <div className="flex items-center gap-2 px-2 py-1.5 text-xs text-muted-foreground">
          <CircleNotch size={12} className="animate-spin" />
          Loading
        </div>
      )}
      {status === "loaded" && childIds.length === 0 && isTreeSection(branchKey) && (
        <div className="px-2 py-1.5 text-xs text-muted-foreground">No notes yet</div>
      )}
      {status === "error" && (
        <button
          type="button"
          onClick={() => void dispatch(loadTreeBranch({ key: branchKey }))}
          className="w-full px-2 py-1.5 text-left text-xs text-muted-foreground hover:text-foreground rounded-md hover:bg-muted/60 focus-ring"
        >
          Could not load. Retry
        </button>
      )}
      {branch?.nextCursor && (
        <button
          type="button"
          disabled={status === "loading"}
          onClick={() => void dispatch(loadTreeBranch({ key: branchKey, more: true }))}
          className="w-full flex items-center gap-2 px-2 py-1.5 text-left text-xs text-muted-foreground hover:text-foreground rounded-md hover:bg-muted/60 disabled:opacity-60 focus-ring"
        >
          {status === "loading" && <CircleNotch size={12} className="animate-spin" />}
          Show more
        </button>
      )}
    </>
  );
}

export const TreeBranchRows = memo(TreeBranchRowsInner);
