import type { ReactNode } from "react";
import { CheckCircle, Info, Warning, WarningCircle, type Icon } from "@phosphor-icons/react";
import { cn } from "@/shared/utils/cn";

type NoticeTone = "neutral" | "warning" | "danger" | "success";

const TONES: Record<NoticeTone, { icon: Icon; shell: string; iconClass: string }> = {
  neutral: { icon: Info, shell: "bg-surface shadow-edge", iconClass: "text-muted-foreground" },
  warning: {
    icon: Warning,
    shell: "border border-amber-500/30 bg-amber-500/5",
    iconClass: "text-amber-600 dark:text-amber-400",
  },
  danger: {
    icon: WarningCircle,
    shell: "border border-red-500/30 bg-red-500/5",
    iconClass: "text-red-600 dark:text-red-400",
  },
  success: {
    icon: CheckCircle,
    shell: "border border-emerald-500/30 bg-emerald-500/5",
    iconClass: "text-emerald-600 dark:text-emerald-400",
  },
};

interface NoticeProps {
  tone: NoticeTone;
  title?: string;
  children?: ReactNode;
  action?: ReactNode;
  testId?: string;
}

/** Callout inside a page or dialog; the action sits right of the text on wide screens. */
export function Notice({ tone, title, children, action, testId }: NoticeProps) {
  const { icon: ToneIcon, shell, iconClass } = TONES[tone];
  return (
    <div
      className={cn("flex flex-col gap-3 rounded-xl p-4 sm:flex-row sm:items-center", shell)}
      role={tone === "danger" ? "alert" : "status"}
      data-testid={testId}
    >
      <div className="flex min-w-0 flex-1 items-start gap-3">
        <ToneIcon size={18} weight="duotone" className={cn("mt-0.5 shrink-0", iconClass)} />
        <div className="min-w-0 text-sm">
          {title && <p className="font-medium text-foreground">{title}</p>}
          {children && (
            <div className={cn("text-muted-foreground", title && "mt-0.5")}>{children}</div>
          )}
        </div>
      </div>
      {action && <div className="shrink-0 pl-[30px] sm:pl-0">{action}</div>}
    </div>
  );
}
