import type { HTMLAttributes, ReactNode } from "react";
import { cn } from "@/shared/utils/cn";

interface PageContainerProps extends HTMLAttributes<HTMLDivElement> {
  /** Drops the width cap, for a page whose table shares the row with a filter rail. */
  wide?: boolean;
}

/** The one centered column every settings, admin, platform and project settings page sits in. */
export function PageContainer({ wide = false, className, ...props }: PageContainerProps) {
  return (
    <div
      className={cn("mx-auto w-full space-y-6 pb-8", !wide && "max-w-5xl", className)}
      {...props}
    />
  );
}

interface PageHeaderProps {
  title: string;
  className?: string;
  /** Actions or status, aligned to the end of the row. */
  children?: ReactNode;
}

/** Title row. The nav already shows the icon, so it takes no icon and no intro text. */
export function PageHeader({ title, className, children }: PageHeaderProps) {
  return (
    <div className={cn("flex min-h-8 items-center justify-between gap-3", className)}>
      <h1 className="min-w-0 truncate text-xl font-bold text-foreground md:text-2xl">{title}</h1>
      {children && <div className="flex shrink-0 items-center gap-2">{children}</div>}
    </div>
  );
}

interface PageSectionProps extends Omit<HTMLAttributes<HTMLElement>, "title"> {
  title: string;
  count?: number;
  /** A fact the controls cannot show, never a restatement of the title. */
  description?: ReactNode;
  actions?: ReactNode;
}

export function PageSection({
  title,
  count,
  description,
  actions,
  className,
  children,
  ...props
}: PageSectionProps) {
  return (
    <section className={cn("space-y-3 pt-2", className)} {...props}>
      <div className="flex min-h-8 flex-wrap items-center justify-between gap-x-3 gap-y-2">
        <div className="min-w-0 flex-1 basis-60">
          <h2 className="flex items-baseline gap-2 text-lg font-semibold text-foreground">
            {title}
            {count !== undefined && (
              <span className="text-sm font-normal tabular-nums text-muted-foreground">
                {count}
              </span>
            )}
          </h2>
          {description && <p className="text-sm text-muted-foreground">{description}</p>}
        </div>
        {actions && <div className="flex items-center gap-2">{actions}</div>}
      </div>
      {children}
    </section>
  );
}
