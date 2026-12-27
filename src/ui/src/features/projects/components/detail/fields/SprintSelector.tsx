import { useRef, useState } from "react";
import { Check } from "@phosphor-icons/react";
import { ActionMenu, ActionMenuItem } from "@/components/ui/action-menu";
import type { Sprint } from "@/features/projects/types";
import { cn } from "@/shared/utils/cn";

interface SprintSelectorProps {
  sprints: Sprint[];
  currentSprintId: string | null;
  onSelect: (sprintId: string | null) => void;
  disabled?: boolean;
  triggerClassName?: string;
}

export function SprintSelector({
  sprints,
  currentSprintId,
  onSelect,
  disabled,
  triggerClassName,
}: SprintSelectorProps) {
  const [isOpen, setIsOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);

  const currentSprint = sprints.find((s) => s.id === currentSprintId);
  const activeSprints = sprints.filter((s) => s.status !== "closed");

  const pick = (sprintId: string | null) => {
    onSelect(sprintId);
    setIsOpen(false);
  };

  const statusColors: Record<string, string> = {
    active: "text-green-600",
    planned: "text-muted-foreground",
    closed: "text-subtle-foreground",
  };

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        onClick={() => !disabled && setIsOpen(!isOpen)}
        disabled={disabled}
        className={cn(
          "flex items-center gap-1.5 px-2 py-1 rounded text-sm border transition-colors disabled:cursor-not-allowed",
          currentSprint
            ? "border-primary/30 bg-primary/10 text-primary"
            : "border-border text-muted-foreground hover:text-foreground hover:bg-muted",
          triggerClassName,
        )}
      >
        {currentSprint ? currentSprint.name : "Backlog"}
      </button>

      <ActionMenu
        open={isOpen}
        onClose={() => setIsOpen(false)}
        triggerRef={triggerRef}
        label="Move to sprint"
        align="left"
        className="w-56"
      >
        <div className="max-h-72 overflow-y-auto">
          <ActionMenuItem onClick={() => pick(null)}>
            <span className="flex-1">Backlog</span>
            {!currentSprintId && <Check size={14} weight="bold" />}
          </ActionMenuItem>
          {activeSprints.map((sprint) => (
            <ActionMenuItem key={sprint.id} onClick={() => pick(sprint.id)}>
              <span className="min-w-0 truncate">{sprint.name}</span>
              <span className={cn("flex-1 text-xs", statusColors[sprint.status])}>
                {sprint.status}
              </span>
              {sprint.id === currentSprintId && <Check size={14} weight="bold" />}
            </ActionMenuItem>
          ))}
        </div>
      </ActionMenu>
    </>
  );
}
