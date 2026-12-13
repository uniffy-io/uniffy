import type { ReactNode } from "react";
import { Info, Warning, WarningCircle } from "@phosphor-icons/react";
import { Card } from "@/components/ui/card";
import { cn } from "@/shared/utils/cn";

type NoticeTone = "neutral" | "warning" | "danger";

const TONE_SHELL: Record<Exclude<NoticeTone, "neutral">, string> = {
  warning: "border border-amber-500/30 bg-amber-500/5",
  danger: "border border-red-500/30 bg-red-500/5",
};

const TONE_ICON: Record<NoticeTone, string> = {
  neutral: "text-muted-foreground",
  warning: "text-amber-600 dark:text-amber-400",
  danger: "text-red-600 dark:text-red-400",
};

/** One line callout above the billing sections; the action sits right of the text on wide screens. */
export function BillingNotice({
  tone,
  title,
  children,
  action,
  testId,
}: {
  tone: NoticeTone;
  title?: string;
  children: ReactNode;
  action?: ReactNode;
  testId?: string;
}) {
  const Icon = tone === "danger" ? WarningCircle : tone === "warning" ? Warning : Info;
  const body = (
    <>
      <div className="flex min-w-0 flex-1 items-start gap-3">
        <Icon size={18} weight="duotone" className={cn("mt-0.5 shrink-0", TONE_ICON[tone])} />
        <div className="min-w-0 text-sm">
          {title && <p className="font-medium text-foreground">{title}</p>}
          <div className={cn("text-muted-foreground", title && "mt-0.5")}>{children}</div>
        </div>
      </div>
      {action && <div className="shrink-0 pl-[30px] sm:pl-0">{action}</div>}
    </>
  );
  const layout = "flex flex-col gap-3 p-4 sm:flex-row sm:items-center";

  if (tone === "neutral") {
    return (
      <Card tone="surface" className={layout} role="status" data-testid={testId}>
        {body}
      </Card>
    );
  }
  return (
    <div
      className={cn("rounded-lg", TONE_SHELL[tone], layout)}
      role={tone === "danger" ? "alert" : "status"}
      data-testid={testId}
    >
      {body}
    </div>
  );
}
