import type { ReactNode } from "react";
import { Card } from "@/components/ui/card";
import { cn } from "@/shared/utils/cn";

/** Row of `StatTile`s above a table. */
export function StatGrid({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) {
  return <div className={cn("grid grid-cols-3 gap-2 md:gap-4", className)} {...props} />;
}

interface StatTileProps {
  label: string;
  value: ReactNode;
  /** A second number that explains the first. */
  detail?: string;
}

export function StatTile({ label, value, detail }: StatTileProps) {
  return (
    <Card tone="surface" className="min-w-0 p-3 md:p-4">
      <p className="truncate text-xl font-bold tabular-nums text-foreground md:text-2xl">{value}</p>
      <p className="text-xs text-muted-foreground md:text-sm">{label}</p>
      {detail && <p className="mt-0.5 truncate text-xs text-subtle-foreground">{detail}</p>}
    </Card>
  );
}
