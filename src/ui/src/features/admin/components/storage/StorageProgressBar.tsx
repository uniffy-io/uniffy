import { Meter } from "@/components/ui/meter";
import { meterPercent } from "@/components/ui/meterPercent";
import { cn } from "@/shared/utils/cn";
import { formatFileSize } from "@/shared/utils/dateFormatting";

interface StorageProgressBarProps {
  usedBytes: number;
  quotaBytes: number | null;
  warnAtPercent?: number;
  showLabels?: boolean;
  className?: string;
  size?: "sm" | "md" | "lg";
}

function getBarColor(percent: number, warnAt: number): string {
  if (percent >= 95) return "bg-red-500";
  if (percent >= warnAt) return "bg-orange-500";
  if (percent >= 60) return "bg-yellow-500";
  return "bg-emerald-500";
}

export function StorageProgressBar({
  usedBytes,
  quotaBytes,
  warnAtPercent = 80,
  showLabels = true,
  className,
  size = "md",
}: StorageProgressBarProps) {
  // Some quota fields send no limit as zero, so zero reads as unlimited like a missing quota.
  const limit = quotaBytes || null;
  const percent = meterPercent(usedBytes, limit);
  const label =
    limit === null
      ? `${formatFileSize(usedBytes)} used (unlimited)`
      : `${formatFileSize(usedBytes)} of ${formatFileSize(limit)} used (${percent.toFixed(1)}%)`;

  return (
    <div className={cn("w-full", className)}>
      <Meter
        value={usedBytes}
        max={limit}
        label="Storage used"
        fillClassName={getBarColor(percent, warnAtPercent)}
        size={size}
      />
      {showLabels && <p className="mt-1 text-xs text-muted-foreground">{label}</p>}
    </div>
  );
}
