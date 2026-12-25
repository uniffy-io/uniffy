import { BillingNotice } from "@/features/billing/components/BillingNotice";
import { Card } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import {
  authoredContentChoice,
  leavingDescription,
  organizationNotes,
  type AccountDeletionPreview,
  type DeletionOrganization,
} from "@/features/settings/utils/accountDeletion";
import { formatDateTimeWithZone } from "@/shared/utils/dateFormatting";

const ERASED = [
  "Your profile and sign-in details",
  "Your private notes, files, projects, tasks and calendars",
  "Your direct conversations with AI assistants",
  "Your settings and your connected calendar accounts",
];

const KEPT = [
  "Content you shared with an organization",
  "Time you logged, with the project it belongs to",
  "Security audit records, without details that identify you",
];

function OrganizationGroup({
  title,
  description,
  organizations,
  testId,
}: {
  title: string;
  description: string;
  organizations: DeletionOrganization[];
  testId: string;
}) {
  if (organizations.length === 0) return null;
  return (
    <Card tone="card" className="p-3" data-testid={testId}>
      <p className="text-sm font-medium text-foreground">{title}</p>
      <ul className="mt-1 space-y-1">
        {organizations.map((organization) => (
          <li key={organization.id}>
            <p className="truncate text-sm text-foreground">{organization.name}</p>
            {organizationNotes(organization).map((note) => (
              <p key={note} className="text-xs text-amber-700 dark:text-amber-400">
                {note}
              </p>
            ))}
          </li>
        ))}
      </ul>
      <p className="mt-2 text-xs text-muted-foreground">{description}</p>
    </Card>
  );
}

function FormerOrganizations({ names }: { names: string[] }) {
  if (names.length === 0) return null;
  return (
    <Card tone="card" className="p-3" data-testid="account-deletion-former">
      <p className="text-sm font-medium text-foreground">You already left</p>
      <ul className="mt-1 space-y-1">
        {names.map((name, index) => (
          // Two organizations can share a name, and the list carries nothing else.
          <li key={`${index}-${name}`} className="truncate text-sm text-foreground">
            {name}
          </li>
        ))}
      </ul>
      <p className="mt-2 text-xs text-muted-foreground">
        Work you did there stays with the organization, also what was private to you, without your
        name.
      </p>
    </Card>
  );
}

function OutcomeList({ title, items }: { title: string; items: string[] }) {
  return (
    <div>
      <p className="text-sm font-medium text-foreground">{title}</p>
      <ul className="mt-1 list-disc space-y-1 pl-5 text-sm text-muted-foreground">
        {items.map((item) => (
          <li key={item}>{item}</li>
        ))}
      </ul>
    </div>
  );
}

interface DeletionReviewStepProps {
  preview: AccountDeletionPreview;
  deleteAuthoredContent: boolean;
  onDeleteAuthoredContentChange: (value: boolean) => void;
}

export function DeletionReviewStep({
  preview,
  deleteAuthoredContent,
  onDeleteAuthoredContentChange,
}: DeletionReviewStepProps) {
  const hasOrganizations =
    preview.leaving.length +
      preview.deleted.length +
      preview.transferRequired.length +
      preview.directoryManaged.length +
      preview.unrecognized.length +
      preview.formerOrganizationNames.length >
    0;
  const authoredContent = authoredContentChoice(preview);

  return (
    <>
      {preview.graceDays > 0 ? (
        <BillingNotice tone="warning" testId="account-deletion-schedule">
          {preview.scheduledFor
            ? `If you confirm now, your account is erased on ${formatDateTimeWithZone(preview.scheduledFor)}. Until then, you can sign in and choose to restore it.`
            : "Your account will be erased after a grace period. Until then, you can sign in and choose to restore it."}
        </BillingNotice>
      ) : (
        <BillingNotice tone="danger" testId="account-deletion-schedule">
          Your account is erased within the hour. This cannot be undone.
        </BillingNotice>
      )}

      {hasOrganizations && (
        <div className="space-y-2">
          <p className="text-sm text-muted-foreground">Your organizations</p>
          <OrganizationGroup
            title="You leave"
            description={leavingDescription(preview)}
            organizations={preview.leaving}
            testId="account-deletion-leaving"
          />
          <OrganizationGroup
            title="Deleted with your account"
            description="You are the only member, so the organization and everything in it is deleted too."
            organizations={preview.deleted}
            testId="account-deletion-deleted"
          />
          <OrganizationGroup
            title="Needs a new owner first"
            description="Other people work here. You choose a new owner in the next step."
            organizations={preview.transferRequired}
            testId="account-deletion-transfer-required"
          />
          <OrganizationGroup
            title="Managed by your organization's directory"
            description="You leave it or are removed from it first. The next step explains how."
            organizations={preview.directoryManaged}
            testId="account-deletion-directory-managed-review"
          />
          <OrganizationGroup
            title="Needs a reload"
            description="This page cannot tell what happens to these organizations. Reload and try again."
            organizations={preview.unrecognized}
            testId="account-deletion-unrecognized-review"
          />
          <FormerOrganizations names={preview.formerOrganizationNames} />
        </div>
      )}

      <OutcomeList title="What is erased" items={ERASED} />
      <OutcomeList title="What stays" items={KEPT} />

      <p className="text-sm text-muted-foreground" data-testid="account-deletion-no-export">
        There is no export step here. Save what you want to keep before you continue.
      </p>

      <Checkbox
        label="Also delete my messages and comments in shared spaces"
        description={authoredContent.description}
        checked={authoredContent.available && deleteAuthoredContent}
        disabled={!authoredContent.available}
        onChange={(event) => onDeleteAuthoredContentChange(event.target.checked)}
        data-testid="account-deletion-authored-content"
      />
    </>
  );
}
