import { useRef, useState } from "react";
import { CaretDown, X } from "@phosphor-icons/react";
import { controlShellClass } from "@/components/ui/input";
import { SubjectAvatar } from "@/components/subject/SubjectAvatar";
import { SubjectPicker } from "@/components/subject/SubjectPicker";
import type { Subject } from "@/components/subject/types";
import { cn } from "@/shared/utils/cn";

interface SubjectSelectProps {
  value: Subject | null;
  onChange: (subject: Subject | null) => void;
  /** Id of the empty field, for a label outside it. */
  id?: string;
  /** Names the filled field, which holds no labelable control. */
  labelledBy?: string;
  placeholder?: string;
  clearLabel?: string;
  excludeIds?: string[];
  disabled?: boolean;
  autoFocus?: boolean;
  /** Offer the caller as a "Me" row. */
  showSelf?: boolean;
}

/** Form field that holds one person. */
export function SubjectSelect({
  value,
  onChange,
  id,
  labelledBy,
  placeholder = "Select a person...",
  clearLabel = "Pick another person",
  excludeIds,
  disabled = false,
  autoFocus = false,
  showSelf = false,
}: SubjectSelectProps) {
  const [isOpen, setIsOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);

  if (value) {
    return (
      <div
        role="group"
        aria-labelledby={labelledBy}
        className={cn(controlShellClass, "flex items-center gap-2.5 px-3 py-2 hover:border-border")}
      >
        <SubjectAvatar subject={value} size="sm" />
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm text-foreground">{value.name}</p>
          {value.email && <p className="truncate text-xs text-muted-foreground">{value.email}</p>}
        </div>
        <button
          type="button"
          onClick={() => onChange(null)}
          disabled={disabled}
          className="focus-ring -m-2 rounded-md p-3 text-muted-foreground transition-colors hover:text-foreground disabled:opacity-50"
          aria-label={clearLabel}
        >
          <X size={14} weight="bold" />
        </button>
      </div>
    );
  }

  return (
    <>
      <button
        ref={triggerRef}
        id={id}
        type="button"
        onClick={() => setIsOpen((open) => !open)}
        disabled={disabled}
        autoFocus={autoFocus}
        aria-haspopup="dialog"
        aria-expanded={isOpen}
        className={cn(
          controlShellClass,
          "focus-ring flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-sm",
          "disabled:cursor-not-allowed disabled:opacity-50",
          isOpen && "border-border-strong",
        )}
      >
        <span className="truncate text-subtle-foreground">{placeholder}</span>
        <CaretDown
          size={16}
          weight="bold"
          className={cn(
            "shrink-0 text-muted-foreground transition-transform duration-200",
            isOpen && "rotate-180",
          )}
        />
      </button>
      {isOpen && (
        <SubjectPicker
          mode="single"
          subjectTypes="users"
          value={[]}
          excludeIds={excludeIds}
          onChange={(_ids, subjects) => {
            setIsOpen(false);
            onChange(subjects[0] ?? null);
          }}
          anchorRef={triggerRef}
          onClose={() => setIsOpen(false)}
          align="left"
          matchAnchorWidth
          showSelf={showSelf}
        />
      )}
    </>
  );
}
