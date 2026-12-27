import { useContext } from "react";
import { useParams } from "react-router-dom";
import {
  Books,
  CaretDoubleLeft,
  CaretDoubleRight,
  ClockCounterClockwise,
  Lightning,
  ListChecks,
  Robot,
} from "@phosphor-icons/react";
import { useAppDispatch, useAppSelector } from "@/app/hooks";
import { SidebarNavRow } from "@/components/layout/SidebarNavRow";
import { SidebarOverlayContext } from "@/components/layout/SidebarOverlayContext";
import { toggleSidebar } from "@/features/agents/store/agentsUiSlice";
import { selectInboxCount } from "@/features/agents/store/agentSkillDraftsSlice";

export function AgentsModuleSidebar() {
  const dispatch = useAppDispatch();
  const isOverlay = useContext(SidebarOverlayContext);
  const { tab } = useParams<{ tab?: string }>();

  // The only count in this sidebar: pending drafts are work to review, not
  // inventory, and they browse at the top of the Skills grid.
  const draftCount = useAppSelector(selectInboxCount);

  const section = tab ?? "agents";

  return (
    <div className="flex h-full flex-col" data-testid="agents-module-sidebar">
      <div className="flex items-center px-3 pt-3 pb-2 gap-2">
        <span className="min-w-0 flex-1 truncate text-xs font-medium uppercase tracking-wider text-muted-foreground">
          Agents
        </span>
        <button
          type="button"
          onClick={() => dispatch(toggleSidebar())}
          className="shrink-0 cursor-pointer rounded-md bg-transparent p-1.5 transition-colors hover:bg-muted"
          title={isOverlay ? "Pin sidebar" : "Collapse sidebar"}
          data-testid="agents-sidebar-collapse-toggle"
        >
          {isOverlay ? (
            <CaretDoubleRight size={16} weight="bold" className="text-primary" />
          ) : (
            <CaretDoubleLeft size={16} weight="bold" className="text-primary" />
          )}
        </button>
      </div>

      <div className="flex-1 space-y-px overflow-y-auto pb-2">
        <SidebarNavRow
          icon={<Robot />}
          label="Agents"
          active={section === "agents"}
          to="/agents/agents"
          testId="agents-sidebar-nav-agents"
        />
        <SidebarNavRow
          icon={<Books />}
          label="Catalog"
          active={section === "catalog"}
          to="/agents/catalog"
          testId="agents-sidebar-nav-catalog"
        />
        <SidebarNavRow
          icon={<Lightning />}
          label="Skills"
          badgeCount={draftCount}
          active={section === "skills"}
          to="/agents/skills"
          testId="agents-sidebar-nav-skills"
        />
        <SidebarNavRow
          icon={<ListChecks />}
          label="Rules"
          active={section === "rules"}
          to="/agents/rules"
          testId="agents-sidebar-nav-rules"
        />
        <SidebarNavRow
          icon={<ClockCounterClockwise />}
          label="Automations"
          active={section === "automations"}
          to="/agents/automations"
          testId="agents-sidebar-nav-automations"
        />
      </div>
    </div>
  );
}
