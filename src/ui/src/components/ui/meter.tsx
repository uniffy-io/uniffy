import { meterPercent } from "@/components/ui/meterPercent";
import { cn } from "@/shared/utils/cn";

type MeterSize = "sm" | "md" | "lg";

const HEIGHTS: Record<MeterSize, string> = {
  sm: "h-1.5",
  md: "h-2.5",
  lg: "h-4",
};

interface MeterProps {
  value: number;
  /** Null when nothing caps the value. */
  max: number | null;
  label: string;
  /** Fill color; callers pick it from what the share means to them. */
  fillClassName: string;
  size?: MeterSize;
  className?: string;
}

/** A track filled to a quantity against its limit, such as seats taken or storage used. */
export function Meter({ value, max, label, fillClassName, size = "md", className }: MeterProps) {
  const percent = meterPercent(value, max);
  const bounded = max !== null && max > 0;
  return (
    <div
      className={cn("w-full overflow-hidden rounded-full bg-muted", HEIGHTS[size], className)}
      role="meter"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={bounded ? max : 100}
      aria-valuenow={bounded ? Math.min(value, max) : percent}
    >
      <div
        className={cn("h-full rounded-full transition-all duration-300", fillClassName)}
        // A sliver stays visible at almost nothing taken, so the track never reads as broken.
        style={{ width: max === null ? "0%" : `${Math.max(0.5, percent)}%` }}
      />
    </div>
  );
}
