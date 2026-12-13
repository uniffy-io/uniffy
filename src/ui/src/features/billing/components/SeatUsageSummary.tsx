import { Button } from "@/components/ui/button";
import { SeatMeter } from "@/features/billing/components/SeatMeter";
import type { BillingUsageInfo } from "@/features/billing/types/billing";
import { seatUsage } from "@/features/billing/utils/memberLimit";
import { countLabel } from "@/features/billing/utils/seats";
import { cn } from "@/shared/utils/cn";

/**
 * Seats taken against the member cap, for the members page beside its invite action. Renders
 * nothing when the organization has no cap, so an empty track never reads as room to spare.
 * "In use" means active members everywhere; with open invitations counted the count says reserved.
 */
export function SeatUsageSummary({
  usage,
  paidSeats,
  isOwner,
  onAddSeats,
  className,
}: {
  usage: BillingUsageInfo;
  /** A paid plan counts seats; Free counts members against its fixed cap. */
  paidSeats: boolean;
  isOwner: boolean;
  onAddSeats: () => void;
  className?: string;
}) {
  const seats = seatUsage(usage);
  if (!seats) return null;
  const label = paidSeats ? "Seats" : "Members";
  const state = seats.pending > 0 ? "reserved" : "in use";

  return (
    <div className={cn("flex items-center gap-3", className)} data-testid="members-seat-usage">
      <div className="min-w-0 flex-1 sm:w-44 sm:flex-none">
        <div className="mb-1.5 flex items-baseline justify-between gap-2 text-xs">
          <span className="text-muted-foreground">{label}</span>
          <span
            className={cn(
              "font-medium tabular-nums text-foreground",
              seats.used > seats.cap && "text-red-600 dark:text-red-400",
            )}
          >
            {seats.used} of {seats.cap} {state}
          </span>
        </div>
        <SeatMeter used={seats.used} cap={seats.cap} label={`${label} ${state}`} size="sm" />
        {seats.pending > 0 && (
          <p className="mt-1 text-[11px] text-subtle-foreground">
            Includes {countLabel(seats.pending, "pending invitation")}
          </p>
        )}
      </div>
      {isOwner && (
        <Button variant="outline" size="md" onClick={onAddSeats} className="h-11 shrink-0 md:h-8">
          Add seats
        </Button>
      )}
    </div>
  );
}
