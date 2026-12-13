import { Button } from "@/components/ui/button";
import { Modal, ModalBody, ModalFooter, ModalHeader } from "@/components/ui/modal";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { BillingPill } from "@/features/billing/components/BillingPill";
import {
  describeTerms,
  versionOrigin,
  type PlanTermsInfo,
} from "@/features/platform/utils/planTerms";

const PLAN_HISTORY_RULE =
  "Newest first. Each organization gets the largest limits of every version from its own to the current one, each at that version's fewest seats.";

interface PlanHistoryDialogProps {
  plan: PlanTermsInfo;
  currency: string;
  onClose: () => void;
}

export function PlanHistoryDialog({ plan, currency, onClose }: PlanHistoryDialogProps) {
  return (
    <Modal onClose={onClose} maxWidth="max-w-3xl">
      <ModalHeader title={`${plan.name} terms history`} description={PLAN_HISTORY_RULE} />
      <ModalBody>
        <Table tone="card">
          <TableHeader>
            <TableRow hoverable={false}>
              <TableHead>Version</TableHead>
              <TableHead>Terms</TableHead>
              <TableHead className="hidden md:table-cell">Note</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {plan.history.map((entry) => (
              <TableRow key={entry.version} hoverable={false}>
                <TableCell className="align-top">
                  <div className="flex flex-col items-start gap-1">
                    <span className="font-medium tabular-nums text-foreground">
                      Version {entry.version}
                    </span>
                    {entry.version === plan.current.version && (
                      <BillingPill tone="info">Current</BillingPill>
                    )}
                    <span className="max-w-40 text-xs text-muted-foreground">
                      {versionOrigin(entry)}
                    </span>
                  </div>
                </TableCell>
                <TableCell className="align-top">
                  <dl className="space-y-0.5 text-xs">
                    {describeTerms(entry.terms, currency).map((line) => (
                      <div key={line.label} className="flex flex-wrap gap-x-1.5">
                        <dt className="text-muted-foreground">{line.label}</dt>
                        <dd className="text-foreground">{line.value}</dd>
                      </div>
                    ))}
                  </dl>
                  {entry.note && (
                    <p className="mt-1 text-xs text-subtle-foreground md:hidden">{entry.note}</p>
                  )}
                </TableCell>
                <TableCell className="hidden align-top text-xs text-muted-foreground md:table-cell">
                  {entry.note || <span className="text-subtle-foreground">No note</span>}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </ModalBody>
      <ModalFooter>
        <Button type="button" variant="ghost" onClick={onClose}>
          Close
        </Button>
      </ModalFooter>
    </Modal>
  );
}
