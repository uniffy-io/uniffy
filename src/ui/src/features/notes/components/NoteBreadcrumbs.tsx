import { useState, useRef, useCallback } from "react";
import { useNavigate } from "react-router-dom";
import { CaretRight, DotsThreeOutline } from "@phosphor-icons/react";
import { useAppDispatch, useAppSelector } from "@/app/hooks";
import { ActionMenu, ActionMenuItem } from "@/components/ui/action-menu";
import { setSelectedNode } from "@/features/notes/store/notesTreeSlice";
import { setSidebarOpen } from "@/features/notes/store/editorSlice";
import type { BreadcrumbItem } from "@/features/notes/utils/notesTreeUtils";

interface NoteBreadcrumbsProps {
  items: BreadcrumbItem[];
}

export function NoteBreadcrumbs({ items }: NoteBreadcrumbsProps) {
  const dispatch = useAppDispatch();
  const navigate = useNavigate();
  const isSidebarOpen = useAppSelector((state) => state.editor.isSidebarOpen);
  const [isDropdownOpen, setIsDropdownOpen] = useState(false);
  const foldersButtonRef = useRef<HTMLButtonElement>(null);

  const handleItemClick = useCallback(
    (item: BreadcrumbItem, itemIndex: number) => {
      if (itemIndex === items.length - 1) return;

      if (!isSidebarOpen) {
        dispatch(setSidebarOpen(true));
      }
      dispatch(setSelectedNode(item.id));

      // Folders open the folder screen, parent notes their editor. The route effect in NotesPage
      // fetches the target and the sidebar reveals it from its ancestors.
      navigate(`/notes/${item.id}`);
    },
    [dispatch, navigate, items, isSidebarOpen],
  );

  if (items.length <= 3) {
    return (
      <nav className="flex items-center gap-1 text-sm text-muted-foreground min-w-0">
        {items.map((item, index) => {
          const isLast = index === items.length - 1;
          const isClickable = !isLast;
          return (
            <span key={item.id} className="flex items-center gap-1 min-w-0">
              {index > 0 && <CaretRight size={12} weight="bold" className="shrink-0" />}
              <span
                onClick={() => isClickable && handleItemClick(item, index)}
                className={`truncate max-w-[150px] ${isLast ? "text-foreground font-medium" : "hover:text-foreground cursor-pointer hover:underline"}`}
                title={item.title}
              >
                {item.title}
              </span>
            </span>
          );
        })}
      </nav>
    );
  }

  // 4+ items: show first, collapsed middle, last 2.
  const firstItem = items[0];
  const collapsedItems = items.slice(1, -2);
  const lastTwoItems = items.slice(-2);
  const lastTwoStartIndex = items.length - 2;

  return (
    <nav className="flex items-center gap-1 text-sm text-muted-foreground min-w-0">
      <span
        onClick={() => handleItemClick(firstItem, 0)}
        className="truncate max-w-[120px] hover:text-foreground cursor-pointer hover:underline"
        title={firstItem.title}
      >
        {firstItem.title}
      </span>

      <CaretRight size={12} weight="bold" className="shrink-0" />

      <button
        ref={foldersButtonRef}
        type="button"
        onClick={() => setIsDropdownOpen((open) => !open)}
        className="flex items-center justify-center w-6 h-6 shrink-0 rounded hover:bg-muted transition-colors"
        title={`${collapsedItems.length} more folder${collapsedItems.length > 1 ? "s" : ""}`}
      >
        <DotsThreeOutline size={14} weight="fill" />
      </button>
      <ActionMenu
        open={isDropdownOpen}
        onClose={() => setIsDropdownOpen(false)}
        triggerRef={foldersButtonRef}
        label="More folders"
        align="left"
      >
        {collapsedItems.map((item, index) => (
          <ActionMenuItem
            key={item.id}
            onClick={() => {
              handleItemClick(item, index + 1);
              setIsDropdownOpen(false);
            }}
            title={item.title}
          >
            <span className="truncate">{item.title}</span>
          </ActionMenuItem>
        ))}
      </ActionMenu>

      <CaretRight size={12} weight="bold" className="shrink-0" />

      {lastTwoItems.map((item, index) => {
        const actualIndex = lastTwoStartIndex + index;
        const isLast = actualIndex === items.length - 1;
        const isClickable = !isLast;
        return (
          <span key={item.id} className="flex items-center gap-1 min-w-0">
            {index > 0 && <CaretRight size={12} weight="bold" className="shrink-0" />}
            <span
              onClick={() => isClickable && handleItemClick(item, actualIndex)}
              className={`truncate max-w-[150px] ${isLast ? "text-foreground font-medium" : "hover:text-foreground cursor-pointer hover:underline"}`}
              title={item.title}
            >
              {item.title}
            </span>
          </span>
        );
      })}
    </nav>
  );
}
