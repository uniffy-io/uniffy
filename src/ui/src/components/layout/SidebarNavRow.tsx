import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import { IconContext } from "@phosphor-icons/react";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/shared/utils/cn";

interface SidebarNavRowProps {
  to: string;
  /** Sized, weighted and toned by the row, so pass the bare icon. */
  icon: ReactNode;
  label: string;
  badgeCount?: number;
  active: boolean;
  onClick?: () => void;
  testId?: string;
}

/** One destination, one row, always spelled out. */
export function SidebarNavRow({
  to,
  icon,
  label,
  badgeCount,
  active,
  onClick,
  testId,
}: SidebarNavRowProps) {
  return (
    <Link
      to={to}
      onClick={onClick}
      title={label}
      data-testid={testId}
      data-active={active ? "true" : "false"}
      aria-current={active ? "page" : undefined}
      className={cn(
        "focus-ring mx-1.5 flex max-w-[calc(100%-12px)] min-w-0 items-center gap-2.5 rounded-md px-3 py-2",
        "text-left text-sm transition-colors pointer-coarse:min-h-11",
        active
          ? "bg-muted text-foreground font-medium"
          : "text-foreground/90 hover:bg-muted/60 hover:text-foreground",
      )}
    >
      <IconContext.Provider
        value={{ size: 16, color: "currentColor", weight: active ? "fill" : "duotone" }}
      >
        <span
          className={cn("flex shrink-0", active ? "text-primary" : "text-muted-foreground")}
          aria-hidden
        >
          {icon}
        </span>
      </IconContext.Provider>
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {badgeCount !== undefined && badgeCount > 0 ? (
        <Badge className="shrink-0 border-transparent bg-primary/10 px-1.5 py-0 text-[10px] text-primary">
          {badgeCount}
        </Badge>
      ) : null}
    </Link>
  );
}
