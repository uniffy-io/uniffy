import { useId, type ReactNode } from "react";
import { X } from "@phosphor-icons/react";
import { SubjectAvatar, SubjectPicker, type Subject } from "@/components/subject";
import { controlShellClass } from "@/components/ui/input";
import { cn } from "@/shared/utils/cn";

const LABEL_CLASS = "mb-1 block text-sm text-muted-foreground";

interface NewOwnerFieldProps {
  selected: Subject | null;
  onPick: (subject: Subject | null) => void;
  /** The current owner, who cannot hand the organization to themselves. */
  excludeIds: string[];
  disabled?: boolean;
  autoFocus?: boolean;
  /** Replaces the search in the tab's own organization; the label points at `inputId`. */
  renderSearch?: (inputId: string) => ReactNode;
}

/** Picks the member an organization passes to; shows the choice with a way to change it. */
export function NewOwnerField({
  selected,
  onPick,
  excludeIds,
  disabled = false,
  autoFocus = false,
  renderSearch,
}: NewOwnerFieldProps) {
  const inputId = useId();
  const labelId = useId();

  return (
    <div>
      {selected ? (
        <p id={labelId} className={LABEL_CLASS}>
          New owner
        </p>
      ) : (
        <label htmlFor={inputId} className={LABEL_CLASS}>
          New owner
        </label>
      )}
      {selected ? (
        <div
          role="group"
          aria-labelledby={labelId}
          className={cn(
            controlShellClass,
            "flex items-center gap-2.5 px-3 py-2 hover:border-border",
          )}
        >
          <SubjectAvatar subject={selected} size="sm" />
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm text-foreground">{selected.name}</p>
            {selected.email && (
              <p className="truncate text-xs text-muted-foreground">{selected.email}</p>
            )}
          </div>
          <button
            type="button"
            onClick={() => onPick(null)}
            disabled={disabled}
            className="focus-ring -m-2 rounded-md p-3 text-muted-foreground transition-colors hover:text-foreground disabled:opacity-50"
            aria-label="Pick another member"
          >
            <X size={14} weight="bold" />
          </button>
        </div>
      ) : renderSearch ? (
        renderSearch(inputId)
      ) : (
        // The picker's results float below its search box; the height keeps them in view.
        <div className="min-h-64">
          <SubjectPicker
            mode="single"
            inputId={inputId}
            subjectTypes="users"
            value={[]}
            excludeIds={excludeIds}
            onChange={(_ids, subjects) => onPick(subjects[0] ?? null)}
            placeholder="Search members..."
            autoFocus={autoFocus}
          />
        </div>
      )}
    </div>
  );
}
