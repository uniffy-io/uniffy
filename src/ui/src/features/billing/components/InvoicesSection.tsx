import type { ReactNode } from "react";
import { ArrowSquareOut, FilePdf, Receipt } from "@phosphor-icons/react";
import { Button } from "@/components/ui/button";
import {
  Table,
  TableBody,
  TableCell,
  TableEmpty,
  TableHead,
  TableHeader,
  TableLoading,
  TableRow,
} from "@/components/ui/table";
import { InvoiceStatusPill } from "@/features/billing/components/BillingPill";
import type { BillingInvoiceInfo } from "@/features/billing/types/billing";
import { showsInvoiceLinks } from "@/features/billing/utils/invoices";
import { formatMinorUnits } from "@/shared/utils/currencyFormatting";
import { formatDateFull, formatDateShort } from "@/shared/utils/dateFormatting";

interface InvoicesSectionProps {
  invoices: BillingInvoiceInfo[];
  loading: boolean;
  error: string | null;
  onRetry: () => void;
}

function periodLabel(invoice: BillingInvoiceInfo): string {
  if (!invoice.periodStart || !invoice.periodEnd) return "-";
  return `${formatDateShort(invoice.periodStart)} to ${formatDateShort(invoice.periodEnd)}`;
}

/** Recent invoices read live from Stripe; the owner opens each on Stripe's page or as a PDF. */
export function InvoicesSection({ invoices, loading, error, onRetry }: InvoicesSectionProps) {
  const showLinks = showsInvoiceLinks(invoices);
  const columns = showLinks ? 6 : 5;

  return (
    <Table data-testid="billing-invoices">
      <TableHeader>
        <TableRow hoverable={false}>
          <TableHead>Invoice</TableHead>
          <TableHead className="hidden sm:table-cell">Date</TableHead>
          <TableHead className="hidden md:table-cell">Period</TableHead>
          <TableHead align="right">Amount</TableHead>
          <TableHead align="center">Status</TableHead>
          {showLinks && (
            <TableHead align="right">
              <span className="sr-only">Links</span>
            </TableHead>
          )}
        </TableRow>
      </TableHeader>
      <TableBody>
        {loading && invoices.length === 0 ? (
          <TableLoading colSpan={columns} message="Loading invoices..." />
        ) : error && invoices.length === 0 ? (
          <TableEmpty
            colSpan={columns}
            icon={<Receipt size={40} weight="duotone" />}
            title="Invoices could not be loaded"
            description="Try again in a moment."
            action={
              <Button variant="outline" size="sm" onClick={onRetry}>
                Retry
              </Button>
            }
          />
        ) : invoices.length === 0 ? (
          <TableEmpty
            colSpan={columns}
            icon={<Receipt size={40} weight="duotone" />}
            title="No invoices yet"
            description="Invoices appear here after the first payment."
          />
        ) : (
          invoices.map((invoice) => (
            <TableRow key={invoice.id}>
              <TableCell>
                <p className="font-medium text-foreground">{invoice.number || "Draft"}</p>
                {invoice.createdAt && (
                  <p className="text-xs text-muted-foreground sm:hidden">
                    {formatDateFull(invoice.createdAt)}
                  </p>
                )}
              </TableCell>
              <TableCell className="hidden text-muted-foreground sm:table-cell">
                {invoice.createdAt ? formatDateFull(invoice.createdAt) : "-"}
              </TableCell>
              <TableCell className="hidden text-muted-foreground md:table-cell">
                {periodLabel(invoice)}
              </TableCell>
              <TableCell align="right" className="tabular-nums">
                {formatMinorUnits(invoice.amountDue, invoice.currency)}
              </TableCell>
              <TableCell align="center">
                <InvoiceStatusPill status={invoice.status} />
              </TableCell>
              {showLinks && (
                <TableCell align="right">
                  <div className="flex flex-col items-end md:flex-row md:items-center md:justify-end md:gap-1">
                    {invoice.hostedInvoiceUrl && (
                      <InvoiceLink
                        href={invoice.hostedInvoiceUrl}
                        label={`Open invoice ${invoice.number}`}
                      >
                        <ArrowSquareOut size={14} weight="bold" />
                        <span className="hidden md:inline">View</span>
                      </InvoiceLink>
                    )}
                    {invoice.invoicePdfUrl && (
                      <InvoiceLink
                        href={invoice.invoicePdfUrl}
                        label={`Download invoice ${invoice.number} as PDF`}
                      >
                        <FilePdf size={14} weight="duotone" />
                        <span className="hidden md:inline">PDF</span>
                      </InvoiceLink>
                    )}
                  </div>
                </TableCell>
              )}
            </TableRow>
          ))
        )}
      </TableBody>
    </Table>
  );
}

function InvoiceLink({
  href,
  label,
  children,
}: {
  href: string;
  label: string;
  children: ReactNode;
}) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      aria-label={label}
      title={label}
      className="focus-ring inline-flex h-11 min-w-11 items-center justify-center gap-1 rounded-md px-2 text-xs font-medium text-muted-foreground transition-colors hover:bg-muted/50 hover:text-foreground md:h-7 md:min-w-7"
    >
      {children}
    </a>
  );
}
