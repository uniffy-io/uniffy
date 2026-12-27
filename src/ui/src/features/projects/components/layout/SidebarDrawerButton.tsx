import { SidebarSimple } from "@phosphor-icons/react";
import { useAppDispatch } from "@/app/hooks";
import { PaneIconButton } from "@/components/ui/pane-header";
import { setSidebarDrawerOpen } from "@/features/projects/store/projectsUiSlice";
import { useBreakpoint } from "@/shared/hooks/useBreakpoint";

/** Phones hold the tree in a drawer, so every projects page header carries the way into it. */
export function SidebarDrawerButton() {
  const dispatch = useAppDispatch();
  const { isMobile } = useBreakpoint();
  if (!isMobile) return null;
  return (
    <PaneIconButton
      active
      onClick={() => dispatch(setSidebarDrawerOpen(true))}
      title="Show projects"
      aria-label="Show projects"
    >
      <SidebarSimple size={16} />
    </PaneIconButton>
  );
}
