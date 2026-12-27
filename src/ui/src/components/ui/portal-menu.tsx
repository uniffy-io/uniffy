/** Portals out of ancestor `overflow: hidden` containers (e.g. Table) into `overlayRoot`. */
import {
  type ReactNode,
  type RefObject,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { useOverlayEscape } from "@/shared/hooks/useOverlayEscape";
import { createPortal } from "react-dom";
import { cn } from "@/shared/utils/cn";
import { overlayRoot } from "@/shared/utils/overlayRoot";
import { popoverShellClass } from "@/components/ui/popover";

interface MenuPosition {
  top: number;
  left: number;
  minWidth: number;
  /** False until the menu has been measured and flipped/clamped to fit the viewport. */
  ready: boolean;
  ownerDocument: Document;
}

export type MenuAnchor =
  | { triggerRef: RefObject<HTMLElement | null>; position?: never }
  | {
      /** `height` is that of the thing the point hangs under, so a menu that flips up clears it. */
      position: { x: number; y: number; height?: number };
      triggerRef?: RefObject<HTMLElement | null>;
    };

type PortalMenuProps = MenuAnchor & {
  open: boolean;
  /** Focuses the first field or button once the menu is placed; `autoFocus` on a child fires while it is still hidden. */
  autoFocus?: boolean;
  /** Runs on Escape and on a press outside. Omit when the trigger is a field that closes its own list. */
  onClose?: () => void;
  children: ReactNode;
  /** Horizontal alignment relative to the trigger. Default: 'right'. */
  align?: "left" | "right";
  /** Menu width. Default: 'w-52'. */
  className?: string;
  /** Grows the menu to the trigger's width, for triggers that look like a form field. */
  matchTriggerWidth?: boolean;
};

const MENU_WIDTH = 208;
const VIEWPORT_MARGIN = 8;

export function PortalMenu({
  open,
  autoFocus = false,
  onClose,
  triggerRef,
  position: anchorPoint,
  children,
  align = "right",
  className = "w-52",
  matchTriggerWidth = false,
}: PortalMenuProps) {
  const anchorX = anchorPoint?.x;
  const anchorY = anchorPoint?.y;
  const anchorHeight = anchorPoint?.height ?? 0;
  const isPointAnchor = anchorPoint !== undefined;
  const menuRef = useRef<HTMLDivElement | null>(null);
  const [position, setPosition] = useState<MenuPosition | null>(null);

  useLayoutEffect(() => {
    // A closed menu renders null (see the guard below), so no reset is needed here;
    // reopening recomputes a fresh position with ready=false before the next paint.
    if (!open) return;
    const trigger = triggerRef?.current;
    if (!trigger && !isPointAnchor) return;
    const rect = trigger?.getBoundingClientRect();
    const left = anchorX ?? (align === "right" ? rect!.right - MENU_WIDTH : rect!.left);
    setPosition({
      top: anchorY ?? rect!.bottom + 4,
      left,
      minWidth: matchTriggerWidth && rect ? rect.width : MENU_WIDTH,
      ready: false,
      ownerDocument: trigger?.ownerDocument ?? document,
    });
  }, [open, triggerRef, align, anchorX, anchorY, isPointAnchor, matchTriggerWidth]);

  const hasPosition = position !== null;

  useLayoutEffect(() => {
    if (!open || !hasPosition) return;
    const trigger = triggerRef?.current;
    const menu = menuRef.current;
    if ((!trigger && !isPointAnchor) || !menu) return;
    const ownerWindow = menu.ownerDocument.defaultView ?? window;
    const measure = () => {
      const rect = trigger?.getBoundingClientRect();
      const menuHeight = menu.offsetHeight;
      const menuWidth = menu.offsetWidth;
      const bottom = anchorY ?? rect!.bottom;
      const topEdge = anchorY !== undefined ? anchorY - anchorHeight : rect!.top;
      const gap = isPointAnchor ? 0 : 4;
      const spaceBelow = ownerWindow.innerHeight - bottom;
      const spaceAbove = topEdge;
      let top: number;
      if (spaceBelow < menuHeight + VIEWPORT_MARGIN && spaceAbove > spaceBelow) {
        top = Math.max(VIEWPORT_MARGIN, topEdge - menuHeight - gap);
      } else {
        top = Math.max(
          VIEWPORT_MARGIN,
          Math.min(bottom + gap, ownerWindow.innerHeight - menuHeight - VIEWPORT_MARGIN),
        );
      }
      // Re-anchor horizontally against the measured width (className may widen the
      // menu past MENU_WIDTH) and clamp so it never spills off the right edge.
      const rawLeft = anchorX ?? (align === "right" ? rect!.right - menuWidth : rect!.left);
      const left = Math.max(
        VIEWPORT_MARGIN,
        Math.min(rawLeft, ownerWindow.innerWidth - menuWidth - VIEWPORT_MARGIN),
      );
      const minWidth = matchTriggerWidth && rect ? rect.width : MENU_WIDTH;
      setPosition((p) =>
        p && (!p.ready || p.top !== top || p.left !== left || p.minWidth !== minWidth)
          ? { ...p, top, left, minWidth, ready: true }
          : p,
      );
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(menu);
    // A field that grows as values are added pushes its menu down.
    if (trigger) observer.observe(trigger);
    ownerWindow.addEventListener("resize", measure);
    ownerWindow.addEventListener("scroll", measure, true);
    return () => {
      observer.disconnect();
      ownerWindow.removeEventListener("resize", measure);
      ownerWindow.removeEventListener("scroll", measure, true);
    };
  }, [
    open,
    hasPosition,
    triggerRef,
    align,
    anchorX,
    anchorY,
    anchorHeight,
    isPointAnchor,
    matchTriggerWidth,
  ]);

  useEffect(() => {
    if (!open || !onClose) return;
    const close = onClose;
    function handleClickOutside(event: MouseEvent) {
      const target = event.target as Node;
      const menu = menuRef.current;
      if (menu?.contains(target)) return;
      // A list opened from inside this menu is mounted after it.
      const nested = target instanceof Element && target.closest("[data-select-portal]");
      if (nested && menu && menu.compareDocumentPosition(nested) & Node.DOCUMENT_POSITION_FOLLOWING)
        return;
      if (triggerRef?.current?.contains(target)) return;
      close();
    }
    const ownerDocument = triggerRef?.current?.ownerDocument ?? document;
    ownerDocument.addEventListener("mousedown", handleClickOutside);
    return () => ownerDocument.removeEventListener("mousedown", handleClickOutside);
  }, [open, onClose, triggerRef]);

  const ready = position?.ready ?? false;
  useEffect(() => {
    if (open && ready && autoFocus)
      menuRef.current
        ?.querySelector<HTMLElement>("input:not(:disabled), button:not(:disabled)")
        ?.focus();
  }, [open, ready, autoFocus]);

  useOverlayEscape(() => onClose?.(), open && !!onClose, position?.ownerDocument);

  if (!open || !position) return null;

  return createPortal(
    <div
      ref={menuRef}
      data-select-portal=""
      style={{
        position: "fixed",
        top: position.top,
        left: position.left,
        minWidth: position.minWidth,
        visibility: position.ready ? "visible" : "hidden",
        maxHeight: "calc(100dvh - 16px)",
        maxWidth: "calc(100vw - 16px)",
      }}
      className={cn(popoverShellClass, "z-[200] overflow-y-auto py-1 text-sm", className)}
    >
      {children}
    </div>,
    overlayRoot(position.ownerDocument),
  );
}
