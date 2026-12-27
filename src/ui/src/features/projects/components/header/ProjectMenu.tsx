import { useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { ClockCountdown, DotsThree, DownloadSimple, Gear } from "@phosphor-icons/react";
import { ActionMenu, ActionMenuItem } from "@/components/ui/action-menu";
import { PaneIconButton } from "@/components/ui/pane-header";
import { ExportTasksModal } from "@/features/projects/components/modals/ExportTasksModal";

interface ProjectMenuProps {
  projectId: string;
  canManage: boolean;
  /** Why the open view cannot be exported right now; null when it can. */
  viewBlockedReason: string | null;
}

/** What belongs to the whole project rather than to the open view. */
export function ProjectMenu({ projectId, canManage, viewBlockedReason }: ProjectMenuProps) {
  const navigate = useNavigate();
  const triggerRef = useRef<HTMLButtonElement>(null);
  const [isOpen, setIsOpen] = useState(false);
  const [isExportOpen, setIsExportOpen] = useState(false);

  return (
    <>
      <PaneIconButton
        ref={triggerRef}
        onClick={() => setIsOpen(true)}
        title="Project options"
        aria-label="Project options"
        aria-haspopup="menu"
        aria-expanded={isOpen}
        data-testid="project-menu"
      >
        <DotsThree size={16} weight="bold" />
      </PaneIconButton>

      <ActionMenu
        open={isOpen}
        onClose={() => setIsOpen(false)}
        triggerRef={triggerRef}
        label="Project options"
        align="left"
      >
        <ActionMenuItem
          onClick={() => navigate(`/projects/${projectId}/time`)}
          data-testid="project-time"
        >
          <ClockCountdown size={16} />
          Time report
        </ActionMenuItem>
        <ActionMenuItem
          onClick={() => {
            setIsOpen(false);
            setIsExportOpen(true);
          }}
        >
          <DownloadSimple size={16} />
          Export tasks
        </ActionMenuItem>
        {canManage && (
          <ActionMenuItem onClick={() => navigate(`/projects/${projectId}/settings`)}>
            <Gear size={16} />
            Project settings
          </ActionMenuItem>
        )}
      </ActionMenu>

      {isExportOpen && (
        <ExportTasksModal
          allowCurrentView
          projectIds={[projectId]}
          viewBlockedReason={viewBlockedReason}
          onClose={() => setIsExportOpen(false)}
        />
      )}
    </>
  );
}
