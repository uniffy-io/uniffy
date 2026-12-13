import { Checkbox } from "@/components/ui/checkbox";
import { capsChangeLines, type CapsChange } from "@/features/platform/utils/accountTerms";

interface ApplyCurrentTermsChoiceProps {
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled: boolean;
  /** One organization's caps before and after, when the page can derive them. */
  change?: CapsChange | null;
  /** An older version gives more than the current one, so its holders lose that difference. */
  olderVersionGivesMore?: boolean;
}

/** A price move keeps the limits unless the operator also applies the plan's current ones. */
export function ApplyCurrentTermsChoice({
  checked,
  onChange,
  disabled,
  change = null,
  olderVersionGivesMore = false,
}: ApplyCurrentTermsChoiceProps) {
  return (
    <div className="space-y-2">
      <Checkbox
        label="Also apply the current limits"
        checked={checked}
        onChange={(event) => onChange(event.target.checked)}
        disabled={disabled}
      />
      {checked ? (
        <div
          className="space-y-2 rounded-lg bg-yellow-100 px-3 py-2 text-xs text-yellow-800 dark:bg-yellow-900/30 dark:text-yellow-400"
          role="alert"
          data-testid="apply-current-terms-note"
        >
          <p>
            The current member and storage limits apply now, not at the renewal. Lower limits take
            effect at once. Members and files stay.
          </p>
          {olderVersionGivesMore && (
            <p>
              An older version gives more than the current one. Organizations that hold it drop to
              the current limits.
            </p>
          )}
          {change && (
            <dl className="space-y-1">
              {capsChangeLines(change).map((line) => (
                <div key={line.label} className="flex flex-wrap gap-x-1.5">
                  <dt>{line.label}:</dt>
                  <dd className="font-medium tabular-nums">
                    {line.before === line.after
                      ? `${line.after}, unchanged`
                      : `${line.before} to ${line.after}`}
                  </dd>
                </div>
              ))}
            </dl>
          )}
        </div>
      ) : (
        <p className="text-xs text-muted-foreground">
          Left unchecked, the limits stay as they are.
        </p>
      )}
    </div>
  );
}
