import { Link } from "react-router-dom";
import { cn } from "@/shared/utils/cn";

interface BillingTermsPointerProps {
  /** Why the plan field is locked, ending where the pointer to the Billing page continues it. */
  lead: string;
  /** Closes the dialog the note sits in before the Billing page opens. */
  onNavigate: () => void;
  className?: string;
}

/**
 * With billing on, a complimentary plan or special terms are how an operator gives an
 * organization another plan or higher limits.
 */
export function BillingTermsPointer({ lead, onNavigate, className }: BillingTermsPointerProps) {
  return (
    <p className={cn("text-xs text-muted-foreground", className)}>
      {lead} grant a complimentary plan or set special terms on the{" "}
      <Link to="/platform/billing" onClick={onNavigate} className="text-primary hover:underline">
        Billing
      </Link>{" "}
      page.
    </p>
  );
}
