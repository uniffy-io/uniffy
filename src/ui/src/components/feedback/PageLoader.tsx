import { useEffect, useState } from "react";
import { SpinnerGap } from "@phosphor-icons/react";
import { cn } from "@/shared/utils/cn";

interface PageLoaderProps {
  className?: string;
  message?: string;
  /** Keeps the frame but holds the spinner back this long, so a short load does not flash one. */
  delayMs?: number;
}

export function PageLoader({ className, message, delayMs = 0 }: PageLoaderProps) {
  const [shown, setShown] = useState(delayMs <= 0);
  useEffect(() => {
    if (delayMs <= 0) return;
    const timer = setTimeout(() => setShown(true), delayMs);
    return () => clearTimeout(timer);
  }, [delayMs]);

  return (
    <div
      aria-busy="true"
      className={cn(
        "flex flex-col items-center justify-center min-h-[60vh] bg-background",
        className,
      )}
    >
      {shown && (
        <>
          <SpinnerGap size={32} className="animate-spin text-primary mb-3" />
          {message && <p className="text-sm text-muted-foreground">{message}</p>}
        </>
      )}
    </div>
  );
}
