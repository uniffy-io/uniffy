import type { ReactNode } from "react";
import { cn } from "@/shared/utils/cn";

type StatusPillTone = "default" | "info" | "success" | "warning" | "danger";

const TONES: Record<StatusPillTone, string> = {
  default: "bg-muted text-muted-foreground",
  info: "bg-primary/10 text-primary",
  success: "bg-green-100 text-green-800 dark:bg-green-900/30 dark:text-green-400",
  warning: "bg-yellow-100 text-yellow-800 dark:bg-yellow-900/30 dark:text-yellow-400",
  danger: "bg-red-100 text-red-800 dark:bg-red-900/30 dark:text-red-400",
};

interface StatusPillProps {
  tone: StatusPillTone;
  children: ReactNode;
  className?: string;
}

/** Read-only state of a thing: enabled, verified, past due. */
export function StatusPill({ tone, children, className }: StatusPillProps) {
  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-medium",
        TONES[tone],
        className,
      )}
    >
      {children}
    </span>
  );
}
