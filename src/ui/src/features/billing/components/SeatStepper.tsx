import { useState } from "react";
import { Minus, Plus } from "@phosphor-icons/react";
import { Button } from "@/components/ui/button";
import { NumberInput } from "@/components/ui/number-input";
import { clampSeats, seatEntry } from "@/features/billing/utils/seats";
import { cn } from "@/shared/utils/cn";

interface SeatStepperProps {
  value: number;
  min: number;
  max: number;
  /** Only ever a count within the range. */
  onChange: (seats: number) => void;
  /** False while the typed count is outside the range, so the caller holds its preview and submit. */
  onValidityChange: (valid: boolean) => void;
  disabled?: boolean;
  id?: string;
  className?: string;
}

/**
 * Seat count picker. A typed count outside the range stays as typed and flagged until it is fixed
 * or stepped: snapping it on blur would reflow the dialog under a click on Cancel.
 */
export function SeatStepper({
  value,
  min,
  max,
  onChange,
  onValidityChange,
  disabled = false,
  id,
  className,
}: SeatStepperProps) {
  const [draft, setDraft] = useState<string | null>(null);

  const commit = () => {
    if (draft !== null && seatEntry(draft, { min, max }) !== null) setDraft(null);
  };

  const step = (seats: number) => {
    setDraft(null);
    onValidityChange(true);
    onChange(clampSeats(seats, { min, max }));
  };

  return (
    <div className={cn("flex items-center gap-1.5", className)}>
      <Button
        type="button"
        variant="outline"
        size="icon"
        className="h-11 w-11 md:h-9 md:w-9"
        aria-label="Remove a seat"
        disabled={disabled || value <= min}
        onClick={() => step(value - 1)}
      >
        <Minus size={14} weight="bold" />
      </Button>
      <NumberInput
        id={id}
        aria-label="Seats"
        min={min}
        max={max}
        step={1}
        inputMode="numeric"
        disabled={disabled}
        value={draft ?? String(value)}
        onChange={(event) => {
          const text = event.target.value;
          setDraft(text);
          const seats = seatEntry(text, { min, max });
          onValidityChange(seats !== null);
          if (seats !== null) onChange(seats);
        }}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key === "Enter") commit();
        }}
        className="h-11 w-16 text-center tabular-nums md:h-9"
      />
      <Button
        type="button"
        variant="outline"
        size="icon"
        className="h-11 w-11 md:h-9 md:w-9"
        aria-label="Add a seat"
        disabled={disabled || value >= max}
        onClick={() => step(value + 1)}
      >
        <Plus size={14} weight="bold" />
      </Button>
    </div>
  );
}
