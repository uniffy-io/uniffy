import { useState } from "react";
import { toast } from "sonner";
import { Modal, ModalBody, ModalFooter, ModalHeader } from "@/components/ui/modal";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { NumberInput } from "@/components/ui/number-input";
import { Select } from "@/components/ui/select";
import { friendlyErrorMessage } from "@/config";
import { useBillingEnabled } from "@/features/billing/hooks/useBillingEnabled";
import { FREE_PLAN_ID } from "@/features/billing/types/billing";
import { billingRejection } from "@/features/billing/utils/billingErrors";
import { platformOrgsApi } from "@/features/platform/api/systemDirectoryApi";
import { BillingTermsPointer } from "@/features/platform/components/BillingTermsPointer";
import { MAX_SLUG_LENGTH, MIN_SLUG_LENGTH, toSlugDraft } from "@/shared/utils/slug";
import type { PlatformOrganizationDetail } from "@uniffy/proto/superadmin/v1/system_directory_pb";

interface Props {
  detail: PlatformOrganizationDetail;
  onClose: () => void;
  onSaved: () => void;
}

const KNOWN_PLANS: string[] = [FREE_PLAN_ID, "pro", "team", "business", "enterprise"];

export function EditOrganizationDialog({ detail, onClose, onSaved }: Props) {
  const summary = detail.summary;
  const [name, setName] = useState(summary?.name ?? "");
  const [slug, setSlug] = useState(summary?.slug ?? "");
  const [domain, setDomain] = useState(detail.domain ?? "");
  const [plan, setPlan] = useState(summary?.plan ?? FREE_PLAN_ID);
  const [maxMembers, setMaxMembers] = useState(
    detail.maxMembers !== undefined ? String(detail.maxMembers) : "",
  );
  const [reason, setReason] = useState("");
  const [submitting, setSubmitting] = useState(false);
  // With billing on the plan and member cap follow what the organization pays for or a comp.
  const capsLocked = useBillingEnabled() === true;

  if (!summary) return null;

  const planOptions = (
    KNOWN_PLANS.includes(summary.plan) ? KNOWN_PLANS : [summary.plan, ...KNOWN_PLANS]
  ).map((value) => ({ value, label: value.charAt(0).toUpperCase() + value.slice(1) }));

  const parsedMax = maxMembers.trim() === "" ? 0 : Number(maxMembers);
  const maxValid = Number.isInteger(parsedMax) && parsedMax >= 0 && parsedMax <= 1_000_000;

  const changes: {
    name?: string;
    slug?: string;
    domain?: string;
    plan?: string;
    maxMembers?: number;
  } = {};
  if (name.trim() !== summary.name) changes.name = name.trim();
  if (slug !== summary.slug) changes.slug = slug;
  if (domain.trim().toLowerCase() !== (detail.domain ?? "")) {
    changes.domain = domain.trim().toLowerCase();
  }
  if (!capsLocked && plan !== summary.plan) changes.plan = plan;
  if (!capsLocked && maxValid && parsedMax !== (detail.maxMembers ?? 0)) {
    changes.maxMembers = parsedMax;
  }

  const hasChanges = Object.keys(changes).length > 0;
  const canSubmit =
    hasChanges &&
    reason.trim().length > 0 &&
    name.trim().length > 0 &&
    slug.length >= MIN_SLUG_LENGTH &&
    maxValid;

  const handleSubmit = async () => {
    if (!canSubmit) return;
    setSubmitting(true);
    try {
      await platformOrgsApi.update({
        organizationId: summary.id,
        reason: reason.trim(),
        ...changes,
      });
      toast.success(`Updated ${summary.name}`);
      onSaved();
      onClose();
    } catch (error) {
      const message = friendlyErrorMessage(billingRejection(error, "Failed to update"));
      if (message) toast.error(message);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal onClose={onClose} closeDisabled={submitting} maxWidth="max-w-md">
      <ModalHeader
        title="Edit organization"
        description={`Changes to ${summary.name} are recorded in the audit log with your reason.`}
      />

      <ModalBody>
        <div>
          <label htmlFor="org-edit-name" className="block text-sm text-muted-foreground mb-1">
            Name
          </label>
          <Input
            id="org-edit-name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            maxLength={255}
            disabled={submitting}
          />
        </div>

        <div>
          <label htmlFor="org-edit-slug" className="block text-sm text-muted-foreground mb-1">
            Slug
          </label>
          <Input
            id="org-edit-slug"
            value={slug}
            onChange={(e) => setSlug(toSlugDraft(e.target.value))}
            maxLength={MAX_SLUG_LENGTH}
            className="font-mono"
            disabled={submitting}
          />
          <p className="text-xs text-muted-foreground mt-1">
            Changing the slug breaks existing links that embed it.
          </p>
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="block text-sm text-muted-foreground mb-1">Plan</label>
            <Select
              value={plan}
              onChange={setPlan}
              options={planOptions}
              disabled={submitting || capsLocked}
              ariaLabel="Plan"
            />
          </div>
          <div>
            <label
              htmlFor="org-edit-max-members"
              className="block text-sm text-muted-foreground mb-1"
            >
              Member cap
            </label>
            <NumberInput
              id="org-edit-max-members"
              min={0}
              value={maxMembers}
              onChange={(e) => setMaxMembers(e.target.value)}
              placeholder="No cap"
              disabled={submitting || capsLocked}
            />
          </div>
          {capsLocked && (
            <BillingTermsPointer
              lead="Billing sets the plan and member cap. To change them,"
              onNavigate={onClose}
              className="col-span-2"
            />
          )}
        </div>

        <div>
          <label htmlFor="org-edit-domain" className="block text-sm text-muted-foreground mb-1">
            Domain
          </label>
          <Input
            id="org-edit-domain"
            value={domain}
            onChange={(e) => setDomain(e.target.value)}
            placeholder="acme.com"
            className="font-mono"
            disabled={submitting}
          />
          <p className="text-xs text-muted-foreground mt-1">
            Recorded as the org's primary mail domain. Nothing matches on it today. Leave empty to
            clear.
          </p>
        </div>

        <div>
          <label htmlFor="org-edit-reason" className="block text-sm text-muted-foreground mb-1">
            Reason
          </label>
          <Textarea
            id="org-edit-reason"
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            rows={2}
            maxLength={1000}
            placeholder="e.g. Ticket #1234, plan upgrade after purchase"
            disabled={submitting}
          />
        </div>
      </ModalBody>

      <ModalFooter>
        <Button type="button" variant="ghost" onClick={onClose} disabled={submitting}>
          Cancel
        </Button>
        <Button
          type="button"
          onClick={handleSubmit}
          loading={submitting}
          disabled={submitting || !canSubmit}
        >
          Save changes
        </Button>
      </ModalFooter>
    </Modal>
  );
}
