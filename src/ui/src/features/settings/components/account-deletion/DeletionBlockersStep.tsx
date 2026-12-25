import { useState } from "react";
import { Link, useLocation } from "react-router-dom";
import { Code, ConnectError } from "@connectrpc/connect";
import { toast } from "sonner";
import { useAppSelector } from "@/app/hooks";
import type { Subject } from "@/components/subject";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { friendlyErrorMessage } from "@/config";
import { NewOwnerField } from "@/features/admin/components/organization/NewOwnerField";
import { useSwitchOrganization } from "@/features/auth/hooks/useSwitchOrganization";
import { selectOrganizations } from "@/features/auth/store/organizationsSlice";
import { BillingNotice } from "@/features/billing/components/BillingNotice";
import {
  directoryWayOut,
  isDeletionBlocked,
  orderTransfers,
  type AccountDeletionPreview,
  type DeletionOrganization,
} from "@/features/settings/utils/accountDeletion";
import { joinNames } from "@/shared/utils/nameList";

/** A refusal that names its reason, such as a new owner whose account is inactive. */
function transferRefusalMessage(error: unknown): string {
  if (error instanceof ConnectError && error.code === Code.PermissionDenied && error.rawMessage) {
    return error.rawMessage;
  }
  const raw = error instanceof Error ? error.message : "";
  return friendlyErrorMessage(raw) || "Could not transfer ownership. Try again.";
}

function organizationList(organizations: DeletionOrganization[]): string {
  return joinNames(organizations.map((organization) => organization.name));
}

function otherMembersLabel(count: number): string {
  return count === 1 ? "1 other member" : `${count} other members`;
}

interface OwnerPickerProps {
  organization: DeletionOrganization;
  onTransfer: (organizationId: string, newOwnerUserId: string) => Promise<void>;
  onTransferred: () => Promise<void>;
}

function OwnerPicker({ organization, onTransfer, onTransferred }: OwnerPickerProps) {
  const currentUserId = useAppSelector((state) => state.auth.user?.id ?? null);
  const [selected, setSelected] = useState<Subject | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);

  const pick = (subject: Subject | null) => {
    setSelected(subject);
    setRefusal(null);
  };

  const transfer = async () => {
    if (!selected || submitting) return;
    setSubmitting(true);
    setRefusal(null);
    try {
      await onTransfer(organization.id, selected.id);
    } catch (err) {
      setRefusal(transferRefusalMessage(err));
      setSubmitting(false);
      return;
    }
    toast.success(`${selected.name} now owns ${organization.name}.`);
    await onTransferred();
    // The reloaded preview drops this row; a reload that failed leaves it, ready for another try.
    setSubmitting(false);
  };

  return (
    <div className="mt-3 space-y-3">
      <NewOwnerField
        selected={selected}
        onPick={pick}
        excludeIds={currentUserId ? [currentUserId] : []}
        disabled={submitting}
      />
      {refusal && (
        <p className="text-sm text-destructive" role="alert">
          {refusal}
        </p>
      )}
      {selected && (
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
          <p className="text-xs text-muted-foreground">
            {selected.name} becomes the owner. You stay as an admin until your account is erased.
          </p>
          <Button
            type="button"
            variant="warning"
            size="md"
            className="shrink-0"
            onClick={() => void transfer()}
            loading={submitting}
            data-testid="account-deletion-transfer"
          >
            {submitting ? "Transferring..." : "Transfer ownership"}
          </Button>
        </div>
      )}
    </div>
  );
}

interface DeletionBlockersStepProps {
  preview: AccountDeletionPreview;
  onTransfer: (organizationId: string, newOwnerUserId: string) => Promise<void>;
  onTransferred: () => Promise<void>;
}

export function DeletionBlockersStep({
  preview,
  onTransfer,
  onTransferred,
}: DeletionBlockersStepProps) {
  const location = useLocation();
  const currentOrganizationId = useAppSelector((state) => state.auth.currentOrganizationId);
  const { requestSwitch, isSwitching, confirmDialog } = useSwitchOrganization();
  const organizations = useAppSelector(selectOrganizations);
  const isSuspended = (organizationId: string) =>
    organizations.some((item) => item.id === organizationId && item.suspended);
  // The switch lands back on this settings page, where the picker for that organization shows.
  const here = location.pathname + location.search;
  const transfers = orderTransfers(preview.transferRequired, currentOrganizationId);
  const cleared = !isDeletionBlocked(preview);

  return (
    <>
      {cleared && (
        <p className="text-sm text-muted-foreground" data-testid="account-deletion-cleared">
          Nothing stands in the way now. Continue to confirm it is you.
        </p>
      )}

      {preview.lastSystemAdmin && (
        <BillingNotice
          tone="danger"
          title="You are the only platform operator"
          testId="account-deletion-last-operator"
        >
          Make another account a platform operator first, then come back to delete this one.
        </BillingNotice>
      )}

      {!preview.passwordSet && (
        <BillingNotice
          tone="warning"
          title="Set a password first"
          testId="account-deletion-password-required"
          action={
            <Link
              to="/auth/forgot-password"
              className="text-sm font-medium text-primary hover:underline"
            >
              Set a password
            </Link>
          }
        >
          You confirm the deletion with your password, and this account has none yet.
        </BillingNotice>
      )}

      {preview.directoryManaged.length > 0 && (
        <BillingNotice
          tone="warning"
          title="Your organization's directory manages this account"
          testId="account-deletion-directory-managed"
        >
          <p>
            {organizationList(preview.directoryManaged)}{" "}
            {preview.directoryManaged.length === 1 ? "manages" : "manage"} members through an
            external directory. Once you are no longer a member, you can delete your account here.
          </p>
          <p className="mt-2">{directoryWayOut(preview.directoryManaged)}</p>
          <p className="mt-2">
            What you made there then stays with the organization, without your name.
          </p>
        </BillingNotice>
      )}

      {preview.unrecognized.length > 0 && (
        <BillingNotice
          tone="warning"
          title="Reload to continue"
          testId="account-deletion-unrecognized"
        >
          This page cannot tell what deleting your account does to{" "}
          {organizationList(preview.unrecognized)}. Reload the page and try again.
        </BillingNotice>
      )}

      {transfers.length > 0 && (
        <div className="space-y-2">
          <p className="text-sm text-muted-foreground">
            Other people work in{" "}
            {transfers.length === 1 ? "this organization" : "these organizations"}. Choose a new
            owner for each before you delete your account.
          </p>
          {transfers.map((organization) => (
            <Card
              key={organization.id}
              tone="card"
              className="p-3"
              data-testid="account-deletion-transfer-organization"
            >
              <p className="truncate text-sm font-medium text-foreground">{organization.name}</p>
              <p className="text-xs text-muted-foreground">
                {otherMembersLabel(organization.otherActiveMemberCount)}
              </p>
              {organization.id === currentOrganizationId ? (
                <OwnerPicker
                  organization={organization}
                  onTransfer={onTransfer}
                  onTransferred={onTransferred}
                />
              ) : isSuspended(organization.id) ? (
                <p className="mt-3 text-xs text-muted-foreground">
                  This organization is suspended, so it cannot be opened to choose a new owner.
                  Write to the people who run this Uniffy server. They can choose one for you or
                  lift the suspension.
                </p>
              ) : (
                <div className="mt-3 flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                  <p className="text-xs text-muted-foreground">
                    A new owner is chosen from inside the organization. Switch to it to pick one.
                  </p>
                  <Button
                    type="button"
                    variant="outline"
                    size="md"
                    className="shrink-0"
                    disabled={isSwitching}
                    onClick={() => void requestSwitch(organization.slug, here)}
                  >
                    Switch to {organization.name}
                  </Button>
                </div>
              )}
            </Card>
          ))}
        </div>
      )}
      {confirmDialog}
    </>
  );
}
