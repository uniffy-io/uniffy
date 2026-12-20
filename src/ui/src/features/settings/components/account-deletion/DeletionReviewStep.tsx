import { BillingNotice } from "@/features/billing/components/BillingNotice";
import { Card } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import type {
  AccountDeletionPreview,
  DeletionOrganization,
} from "@/features/settings/utils/accountDeletion";
import { formatDateFull } from "@/shared/utils/dateFormatting";

const ERASED = [
  "Your profile and sign-in details",
  "Your private notes and files, and your direct conversations with AI assistants",
  "Your settings",
];

const KEPT = [
  "Content you shared with an organization",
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
      <ul className="mt-1 space-y-0.5">
        {organizations.map((organization) => (
          <li key={organization.id} className="truncate text-sm text-foreground">
            {organization.name}
          </li>
        ))}
      </ul>
      <p className="mt-2 text-xs text-muted-foreground">{description}</p>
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
      preview.unrecognized.length >
    0;

  return (
    <>
      {preview.graceDays > 0 ? (
        <BillingNotice tone="warning" testId="account-deletion-schedule">
          {preview.scheduledFor
            ? `Your account will be erased on ${formatDateFull(preview.scheduledFor)}. Until then, you can sign in and choose to restore it.`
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
            description='Shared documents pass to a colleague. Your messages and comments stay and show "Deleted user" as their author.'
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
            description="An administrator removes you from the directory first. Until then, the account stays."
            organizations={preview.directoryManaged}
            testId="account-deletion-directory-managed-review"
          />
          <OrganizationGroup
            title="Needs a reload"
            description="This page cannot tell what happens to these organizations. Reload and try again."
            organizations={preview.unrecognized}
            testId="account-deletion-unrecognized-review"
          />
        </div>
      )}

      <OutcomeList title="What is erased" items={ERASED} />
      <OutcomeList title="What stays" items={KEPT} />

      <Checkbox
        label="Also delete my messages and comments in shared spaces"
        description="Shared documents and projects stay, because other people work in them."
        checked={deleteAuthoredContent}
        onChange={(event) => onDeleteAuthoredContentChange(event.target.checked)}
        data-testid="account-deletion-authored-content"
      />
    </>
  );
}
