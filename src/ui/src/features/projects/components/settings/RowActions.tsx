import { PencilSimple, Trash } from "@phosphor-icons/react";
import { Button } from "@/components/ui/button";

interface RowActionsProps {
  /** Name of the row's item, read out by the button labels. */
  name: string;
  onEdit?: () => void;
  onDelete?: () => void;
  /** Why the item has to stay; disables the button and becomes its tooltip. */
  deleteBlockedReason?: string | null;
}

/** Edit and delete at the end of a settings row. */
export function RowActions({ name, onEdit, onDelete, deleteBlockedReason }: RowActionsProps) {
  return (
    <div className="flex shrink-0 items-center gap-1">
      {onEdit && (
        <Button
          variant="ghost"
          size="icon"
          onClick={onEdit}
          title="Edit"
          aria-label={`Edit ${name}`}
        >
          <PencilSimple size={16} />
        </Button>
      )}
      {onDelete && (
        <span title={deleteBlockedReason ?? "Delete"}>
          <Button
            variant="ghost"
            size="icon"
            onClick={onDelete}
            disabled={Boolean(deleteBlockedReason)}
            aria-label={`Delete ${name}`}
            className="hover:text-red-500"
          >
            <Trash size={16} />
          </Button>
        </span>
      )}
    </div>
  );
}
