import type { ReactNode } from "react";
import { NavLink } from "react-router-dom";
import { cn } from "@/shared/utils/cn";

export interface TabItem {
  to: string;
  label: string;
  /** Match the route exactly instead of as a prefix. */
  end?: boolean;
  badge?: ReactNode;
  testId?: string;
}

interface TabsProps {
  items: TabItem[];
  className?: string;
}

/** Underline tab strip; active state derives from the route match. */
export function Tabs({ items, className }: TabsProps) {
  return (
    <nav className={cn("flex items-center gap-0", className)} data-testid="tabs">
      {items.map((item) => (
        <NavLink
          key={item.to}
          to={item.to}
          end={item.end}
          data-testid={item.testId}
          className={({ isActive }) =>
            cn(
              "inline-flex items-center gap-1.5 px-4 py-2 text-sm -mb-px border-b-2 transition-colors",
              isActive
                ? "text-primary border-primary font-medium"
                : "text-muted-foreground border-transparent hover:text-foreground",
            )
          }
        >
          {item.label}
          {item.badge}
        </NavLink>
      ))}
    </nav>
  );
}

interface TabStripProps<T extends string> {
  items: { value: T; label: string }[];
  value: T;
  onChange: (value: T) => void;
  ariaLabel: string;
}

/** Tab strip for state that lives in the page rather than in the route. */
export function TabStrip<T extends string>({
  items,
  value,
  onChange,
  ariaLabel,
}: TabStripProps<T>) {
  return (
    <div
      role="tablist"
      aria-label={ariaLabel}
      className="flex overflow-x-auto shadow-[inset_0_-1px_0_var(--color-border)]"
    >
      {items.map((item) => {
        const active = item.value === value;
        return (
          <button
            key={item.value}
            type="button"
            role="tab"
            aria-selected={active}
            onClick={() => onChange(item.value)}
            className={cn(
              "min-h-11 shrink-0 whitespace-nowrap border-b-2 px-4 text-sm font-medium transition-colors focus-ring",
              active
                ? "border-primary text-primary"
                : "border-transparent text-muted-foreground hover:text-foreground",
            )}
          >
            {item.label}
          </button>
        );
      })}
    </div>
  );
}
