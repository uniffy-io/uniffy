import * as React from "react";
import { cn } from "@/shared/utils/cn";

/** The band at the top of a pane: what is open, its actions and its controls. */
export function PaneHeader({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      className={cn("shrink-0 border-b border-border-strong bg-surface", className)}
      {...props}
    />
  );
}

interface PaneHeaderBarProps extends Omit<React.HTMLAttributes<HTMLDivElement>, "title"> {
  /** Chrome that sits before the icon, such as a sidebar toggle. */
  leading?: React.ReactNode;
  /** The item's own avatar, emoji or type icon. A page has none. */
  icon?: React.ReactNode;
  title: React.ReactNode;
  /** For a page the navigation already names: the title is read out, not drawn. */
  hideTitle?: boolean;
  subtitle?: React.ReactNode;
  /** Small row above the bar, typically a back link. */
  eyebrow?: React.ReactNode;
  /** Draws the seam under the bar when a controls row follows. */
  divided?: boolean;
  compact?: boolean;
  /** The title keeps to its own width, for a bar whose controls follow it instead of facing it. */
  fitTitle?: boolean;
  /** Controls that do not fit drop to a second line, and the title is never cut to make room. */
  wrap?: boolean;
}

export function PaneHeaderBar({
  leading,
  icon,
  title,
  hideTitle = false,
  subtitle,
  eyebrow,
  divided = false,
  compact = false,
  fitTitle = false,
  wrap = false,
  className,
  children,
  ...props
}: PaneHeaderBarProps) {
  return (
    <div className={cn(divided && "border-b border-border", className)} {...props}>
      {eyebrow && (
        <div className="flex items-center gap-3 px-3 pt-2 md:px-4 md:pt-3">{eyebrow}</div>
      )}
      <div
        className={cn(
          "flex items-center gap-2 px-3 md:gap-3 md:px-4",
          compact ? "py-1" : "py-2 md:py-3",
          wrap && "flex-wrap",
        )}
      >
        {leading}
        {icon}
        {hideTitle ? (
          <h1 className="sr-only">{title}</h1>
        ) : (
          <div className={cn(wrap ? "min-w-max" : "min-w-0", !fitTitle && "flex-1")}>
            <h1 className="flex items-center gap-2 truncate text-sm font-medium text-foreground md:text-base">
              {title}
            </h1>
            {subtitle && <p className="truncate text-xs text-muted-foreground">{subtitle}</p>}
          </div>
        )}
        {children}
      </div>
    </div>
  );
}

/** The controls row under the bar: filters, view switchers, bulk actions. */
export const PaneHeaderControls = React.forwardRef<
  HTMLDivElement,
  React.HTMLAttributes<HTMLDivElement>
>(({ className, ...props }, ref) => (
  <div
    ref={ref}
    className={cn("flex flex-wrap items-center gap-2 px-3 py-2 md:gap-3 md:px-4", className)}
    {...props}
  />
));
PaneHeaderControls.displayName = "PaneHeaderControls";

/** Back link for the eyebrow slot. */
export function PaneBackLink({
  className,
  ...props
}: React.ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button
      type="button"
      className={cn(
        "flex items-center gap-1.5 text-xs text-muted-foreground transition-colors hover:text-foreground",
        className,
      )}
      {...props}
    />
  );
}

export const paneIconButtonClass =
  "shrink-0 rounded-md p-1.5 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:pointer-events-none disabled:opacity-40";

/** Icon-only action in a pane header; `active` paints it in the accent. Touch screens get a 44px target. */
export const PaneIconButton = React.forwardRef<
  HTMLButtonElement,
  React.ButtonHTMLAttributes<HTMLButtonElement> & { active?: boolean }
>(({ className, active = false, ...props }, ref) => (
  <button
    ref={ref}
    type="button"
    className={cn(
      paneIconButtonClass,
      "focus-ring inline-flex items-center justify-center pointer-coarse:min-h-11 pointer-coarse:min-w-11",
      active && "text-primary hover:bg-primary/10 hover:text-primary",
      className,
    )}
    {...props}
  />
));
PaneIconButton.displayName = "PaneIconButton";
