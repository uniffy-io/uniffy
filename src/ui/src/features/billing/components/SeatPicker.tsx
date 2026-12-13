import { SeatStepper } from "@/features/billing/components/SeatStepper";
import type { BillingPlanOfferInfo } from "@/features/billing/types/billing";
import type { SeatBounds } from "@/features/billing/utils/seats";
import { seatRangeNote } from "@/features/billing/utils/seats";
import { formatMinorUnits } from "@/shared/utils/currencyFormatting";

interface SeatPickerProps {
  id: string;
  offer: BillingPlanOfferInfo;
  bounds: SeatBounds;
  seats: number;
  /** False while the typed count is outside the range; the caller holds its submit meanwhile. */
  valid: boolean;
  onSeatsChange: (seats: number) => void;
  onValidityChange: (valid: boolean) => void;
  disabled?: boolean;
}

/** Seats for a first subscription with the monthly total they cost, or the allowed range. */
export function SeatPicker({
  id,
  offer,
  bounds,
  seats,
  valid,
  onSeatsChange,
  onValidityChange,
  disabled = false,
}: SeatPickerProps) {
  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-3">
        <label htmlFor={id} className="text-sm text-muted-foreground">
          Seats
        </label>
        <SeatStepper
          id={id}
          value={seats}
          min={bounds.min}
          max={bounds.max}
          onChange={onSeatsChange}
          onValidityChange={onValidityChange}
          disabled={disabled}
        />
      </div>
      {!valid ? (
        <p className="text-xs text-red-600 dark:text-red-400" role="alert">
          {seatRangeNote(offer.name, bounds.min, bounds.max)}
        </p>
      ) : (
        offer.unitAmount !== null && (
          <p className="flex items-baseline justify-between gap-3 text-sm">
            <span className="text-muted-foreground">Monthly total</span>
            <span className="font-medium tabular-nums text-foreground">
              {formatMinorUnits(seats * offer.unitAmount, offer.currency)}
            </span>
          </p>
        )
      )}
    </div>
  );
}
