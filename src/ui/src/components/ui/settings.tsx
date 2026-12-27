import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/shared/utils/cn";

/** Card of setting rows with hairlines between them. */
export function SettingGroup({
  className,
  ...props
}: Omit<React.ComponentProps<typeof Card>, "tone">) {
  return <Card tone="surface" className={cn("divide-y divide-border/60", className)} {...props} />;
}

interface SettingRowProps {
  title: string;
  /** Id of the row's input, which makes the title its label. */
  htmlFor?: string;
  /** A consequence, a hidden limit or data loss, never a restatement of the title. */
  description?: ReactNode;
  badge?: ReactNode;
  /** Puts a wide control under the text on phones instead of squeezing it beside the text. */
  stackOnMobile?: boolean;
  /** Content that needs the full width, drawn under the title. */
  below?: ReactNode;
  children?: ReactNode;
}

/** One setting: text on the left, its control on the right. */
export function SettingRow({
  title,
  htmlFor,
  description,
  badge,
  stackOnMobile = false,
  below,
  children,
}: SettingRowProps) {
  return (
    <div className="p-4 md:px-5">
      <div
        className={cn(
          "flex gap-x-6 gap-y-3",
          stackOnMobile ? "flex-col sm:flex-row sm:items-center" : "items-center",
        )}
      >
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-sm font-medium text-foreground">
              {htmlFor ? <label htmlFor={htmlFor}>{title}</label> : title}
            </h3>
            {badge}
          </div>
          {description && (
            <div className="mt-0.5 max-w-prose text-sm text-muted-foreground">{description}</div>
          )}
        </div>
        {children && <div className="shrink-0">{children}</div>}
      </div>
      {below && <div className="mt-3">{below}</div>}
    </div>
  );
}

interface SettingsFooterProps {
  /** Left out inside a `<form>`, where the button submits instead. */
  onSave?: () => void;
  saving: boolean;
  disabled?: boolean;
  label?: string;
  /** False explains why the controls are read only. */
  canEdit?: boolean;
  testId?: string;
  /** Secondary actions, left of the save button. */
  children?: ReactNode;
}

/** Save bar under a form page. */
export function SettingsFooter({
  onSave,
  saving,
  disabled = false,
  label = "Save changes",
  canEdit = true,
  testId,
  children,
}: SettingsFooterProps) {
  return (
    <div className="flex flex-wrap items-center justify-end gap-3">
      {!canEdit && (
        <p className="mr-auto text-sm text-muted-foreground">
          You need owner or admin role to change these settings.
        </p>
      )}
      {children}
      <Button
        type={onSave ? "button" : "submit"}
        size="md"
        onClick={onSave}
        disabled={disabled || !canEdit}
        loading={saving}
        data-testid={testId}
      >
        {label}
      </Button>
    </div>
  );
}

/** Placeholder with the shape of a `SettingGroup` while its values load. */
export function SettingGroupSkeleton({ rows = 3 }: { rows?: number }) {
  return (
    <SettingGroup aria-busy="true">
      {Array.from({ length: rows }, (_, index) => (
        <div key={index} className="flex items-center justify-between gap-6 p-4 md:px-5">
          <div className="space-y-2">
            <Skeleton className="w-40" />
            <Skeleton className="w-56" />
          </div>
          <Skeleton variant="rectangular" className="h-6 w-11" />
        </div>
      ))}
    </SettingGroup>
  );
}

interface EmptyCardProps {
  icon?: ReactNode;
  title: string;
  description?: ReactNode;
  action?: ReactNode;
}

/** Empty state for a list that is not a table. */
export function EmptyCard({ icon, title, description, action }: EmptyCardProps) {
  return (
    <Card tone="surface" className="flex flex-col items-center px-6 py-12 text-center">
      {icon && <div className="mb-3 text-subtle-foreground">{icon}</div>}
      <p className="text-sm font-medium text-foreground">{title}</p>
      {description && <p className="mt-1 max-w-sm text-sm text-muted-foreground">{description}</p>}
      {action && <div className="mt-4">{action}</div>}
    </Card>
  );
}
