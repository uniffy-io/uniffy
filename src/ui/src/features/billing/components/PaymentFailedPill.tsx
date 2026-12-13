import { useEffect, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { Warning, WarningCircle } from "@phosphor-icons/react";
import { Button } from "@/components/ui/button";
import { popoverShellClass } from "@/components/ui/popover";
import { useBillingSummary } from "@/features/billing/hooks/useBilling";
import { BILLING_PATH } from "@/features/billing/utils/paths";
import { paymentNotice } from "@/features/billing/utils/subscription";
import { useOverlayEscape } from "@/shared/hooks/useOverlayEscape";
import { useRefreshOnReturn } from "@/shared/hooks/useRefreshOnReturn";
import { cn } from "@/shared/utils/cn";

/**
 * Tells the org OWNER, on every page, that Stripe cannot collect a payment. A pill in the top nav
 * covers no page content, so it stays until the payment is fixed. The billing page words the same
 * state itself, so the pill neither shows nor loads there.
 */
export function PaymentFailedPill() {
  const { pathname } = useLocation();
  if (pathname === BILLING_PATH || pathname.startsWith(`${BILLING_PATH}/`)) return null;
  return <PaymentFailedNotice />;
}

function PaymentFailedNotice() {
  const navigate = useNavigate();
  const { account, plans, refreshQuietly } = useBillingSummary("owner");
  const [open, setOpen] = useState(false);
  const wrapperRef = useRef<HTMLDivElement>(null);
  const notice = account ? paymentNotice(account, plans) : null;

  // The owner may fix the card in another tab; coming back here reads the new status.
  useRefreshOnReturn(refreshQuietly, notice !== null);

  useEffect(() => {
    if (!open) return;
    function handlePointerDown(event: MouseEvent) {
      if (wrapperRef.current?.contains(event.target as Node)) return;
      setOpen(false);
    }
    document.addEventListener("mousedown", handlePointerDown, true);
    return () => document.removeEventListener("mousedown", handlePointerDown, true);
  }, [open]);

  useOverlayEscape(() => setOpen(false), open);

  if (!notice) return null;

  const Icon = notice.unpaid ? WarningCircle : Warning;
  const tone = notice.unpaid
    ? "border-red-500/40 bg-red-500/10 text-red-600 hover:bg-red-500/15 dark:text-red-400"
    : "border-amber-500/40 bg-amber-500/10 text-amber-700 hover:bg-amber-500/15 dark:text-amber-300";

  return (
    <div ref={wrapperRef} className="relative" data-testid="billing-payment-pill">
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        className={cn(
          "flex h-7 items-center gap-1.5 rounded-md border px-1.5 transition-colors",
          tone,
        )}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={`${notice.title}. Show details`}
        title={notice.title}
      >
        <Icon size={14} weight="fill" />
        <span className="hidden text-[11px] font-medium md:inline">{notice.title}</span>
      </button>
      {open && (
        <div
          role="dialog"
          aria-label={notice.title}
          className={cn(
            popoverShellClass,
            "absolute right-0 z-[100] mt-1.5 w-[min(320px,calc(100vw-2rem))] origin-top-right rounded-xl",
            "animate-in fade-in slide-in-from-top-2 duration-150",
          )}
        >
          <div className="flex flex-col gap-3 px-3.5 py-3">
            <div>
              <h2 className="text-sm font-semibold">{notice.title}</h2>
              <p className="mt-0.5 text-xs text-muted-foreground">{notice.detail}</p>
            </div>
            <Button
              variant="default"
              size="sm"
              className="h-11 self-start md:h-7"
              onClick={() => {
                setOpen(false);
                navigate(BILLING_PATH);
              }}
            >
              Update payment method
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
