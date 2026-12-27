import { useRef, useState, type PointerEvent } from "react";
import { cn } from "@/shared/utils/cn";
import { TABLE_COLUMNS } from "@/features/projects/constants";
import { columnWidthProperty } from "@/features/projects/components/views/table/tableColumns";

/** Marks the element that carries the column width properties. */
export const COLUMN_WIDTHS_ATTRIBUTE = "data-column-widths";

interface ColumnResizeHandleProps {
  columnKey: string;
  minWidth?: number;
  onResize: (columnKey: string, width: number) => void;
}

interface Drag {
  table: HTMLElement;
  startX: number;
  startWidth: number;
  width: number;
}

/** The right edge of a header cell. The width is stored once, when the drag ends. */
export function ColumnResizeHandle({
  columnKey,
  minWidth = TABLE_COLUMNS.MIN_COLUMN_WIDTH,
  onResize,
}: ColumnResizeHandleProps) {
  const dragRef = useRef<Drag | null>(null);
  const [isResizing, setIsResizing] = useState(false);

  const handlePointerDown = (event: PointerEvent<HTMLDivElement>) => {
    const table = event.currentTarget.closest<HTMLElement>(`[${COLUMN_WIDTHS_ATTRIBUTE}]`);
    const cell = event.currentTarget.parentElement;
    if (event.button !== 0 || !table || !cell) return;
    event.stopPropagation();
    event.currentTarget.setPointerCapture(event.pointerId);
    const width = cell.offsetWidth;
    dragRef.current = { table, startX: event.clientX, startWidth: width, width };
    setIsResizing(true);
  };

  const handlePointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag) return;
    const wanted = drag.startWidth + event.clientX - drag.startX;
    drag.width = Math.min(TABLE_COLUMNS.MAX_COLUMN_WIDTH, Math.max(minWidth, wanted));
    drag.table.style.setProperty(columnWidthProperty(columnKey), `${drag.width}px`);
  };

  // Fires after a release and after a cancelled pointer alike.
  const handleLostCapture = () => {
    const drag = dragRef.current;
    dragRef.current = null;
    setIsResizing(false);
    if (drag && drag.width !== drag.startWidth) onResize(columnKey, drag.width);
  };

  return (
    <div
      role="separator"
      aria-orientation="vertical"
      className={cn(
        "absolute top-0 right-0 h-full w-1.5 cursor-col-resize touch-none select-none z-10",
        "hover:bg-primary/60 transition-colors",
        isResizing && "bg-primary",
      )}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onLostPointerCapture={handleLostCapture}
      onMouseDown={(event) => event.preventDefault()}
      onClick={(event) => event.stopPropagation()}
    />
  );
}
