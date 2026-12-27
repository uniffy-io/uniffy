import { useId, type ReactNode } from "react";
import { SubjectSelect, type Subject } from "@/components/subject";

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
      {!selected && renderSearch ? (
        renderSearch(inputId)
      ) : (
        <SubjectSelect
          id={inputId}
          labelledBy={labelId}
          value={selected}
          onChange={onPick}
          excludeIds={excludeIds}
          placeholder="Select a member..."
          clearLabel="Pick another member"
          disabled={disabled}
          autoFocus={autoFocus}
        />
      )}
    </div>
  );
}
