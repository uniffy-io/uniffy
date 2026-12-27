import { useRef, useState, type RefObject } from "react";
import { Check } from "@phosphor-icons/react";
import { ActionMenu, ActionMenuItem } from "@/components/ui/action-menu";
import type { SelectOption } from "@/features/projects/types";
import { statusPaint } from "@/features/projects/utils/statusPaint";
import { cn } from "@/shared/utils/cn";

interface OptionMenuProps {
  label: string;
  options: SelectOption[];
  currentId: string;
  onSelect: (optionId: string) => void;
  onClose: () => void;
  triggerRef: RefObject<HTMLElement | null>;
  /** Overrides the stored option colour for the swatch (statuses derive theirs from order). */
  swatch?: (option: SelectOption) => string;
}

export function OptionMenu({
  label,
  options,
  currentId,
  onSelect,
  onClose,
  triggerRef,
  swatch,
}: OptionMenuProps) {
  return (
    <ActionMenu open onClose={onClose} triggerRef={triggerRef} label={label} align="left">
      <div className="max-h-72 overflow-y-auto">
        {options.map((option) => (
          <ActionMenuItem
            key={option.id}
            onClick={() => {
              onSelect(option.id);
              onClose();
            }}
          >
            <span
              className="w-2 h-2 rounded-full shrink-0"
              style={{ background: swatch ? swatch(option) : option.color }}
            />
            <span className="min-w-0 flex-1 truncate">{option.label}</span>
            {option.id === currentId && <Check size={14} weight="bold" />}
          </ActionMenuItem>
        ))}
      </div>
    </ActionMenu>
  );
}

interface StatusPickerProps {
  currentOption: SelectOption;
  options: SelectOption[];
  onSelect: (optionId: string) => void;
  disabled?: boolean;
  triggerClassName?: string;
  appearance?: "badge" | "plain";
}

export function StatusPicker({
  currentOption,
  options,
  onSelect,
  disabled,
  triggerClassName,
  appearance = "badge",
}: StatusPickerProps) {
  const [isOpen, setIsOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const paint = statusPaint(options, currentOption.id);

  return (
    <div className="inline-block">
      <button
        ref={triggerRef}
        type="button"
        onClick={() => !disabled && setIsOpen((v) => !v)}
        disabled={disabled}
        className={cn(
          "inline-flex items-center gap-2 px-3 py-1.5 rounded-md text-sm font-medium transition-opacity hover:opacity-80 disabled:cursor-not-allowed disabled:opacity-60",
          appearance === "plain" && "border-0 bg-transparent text-foreground hover:opacity-100",
          triggerClassName,
        )}
        style={
          appearance === "badge"
            ? {
                backgroundColor: paint.translucent,
                border: `1px solid ${paint.translucent}`,
              }
            : undefined
        }
      >
        <div className="w-2 h-2 rounded-full" style={{ background: paint.gradient }} />
        <span style={appearance === "badge" ? { color: paint.solid } : undefined}>
          {currentOption.label}
        </span>
      </button>
      {isOpen && (
        <OptionMenu
          label="Status"
          triggerRef={triggerRef}
          options={options}
          swatch={(o) => statusPaint(options, o.id).gradient}
          currentId={currentOption.id}
          onSelect={onSelect}
          onClose={() => setIsOpen(false)}
        />
      )}
    </div>
  );
}

interface PriorityPickerProps {
  currentOption: SelectOption;
  options: SelectOption[];
  onSelect: (optionId: string) => void;
  disabled?: boolean;
  triggerClassName?: string;
  appearance?: "badge" | "plain";
}

export function PriorityPicker({
  currentOption,
  options,
  onSelect,
  disabled,
  triggerClassName,
  appearance = "badge",
}: PriorityPickerProps) {
  const [isOpen, setIsOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);

  return (
    <div className="inline-block">
      <button
        ref={triggerRef}
        type="button"
        onClick={() => !disabled && setIsOpen((v) => !v)}
        disabled={disabled}
        className={cn(
          "inline-flex items-center px-2 py-0.5 rounded-md text-xs font-semibold border transition-opacity hover:opacity-80 disabled:cursor-not-allowed disabled:opacity-60",
          appearance === "plain" && "border-0 bg-transparent text-foreground hover:opacity-100",
          triggerClassName,
        )}
        style={
          appearance === "badge"
            ? {
                backgroundColor: `${currentOption.color}15`,
                borderColor: `${currentOption.color}30`,
                color: currentOption.color,
              }
            : undefined
        }
      >
        {appearance === "plain" && (
          <span
            className="size-2 shrink-0 rounded-full"
            style={{ backgroundColor: currentOption.color }}
          />
        )}
        {currentOption.label}
      </button>
      {isOpen && (
        <OptionMenu
          label="Priority"
          triggerRef={triggerRef}
          options={options}
          currentId={currentOption.id}
          onSelect={onSelect}
          onClose={() => setIsOpen(false)}
        />
      )}
    </div>
  );
}
