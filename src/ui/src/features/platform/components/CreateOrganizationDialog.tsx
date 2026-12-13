import { useState } from "react";
import { toast } from "sonner";
import { Modal, ModalBody, ModalFooter, ModalHeader } from "@/components/ui/modal";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { friendlyErrorMessage } from "@/config";
import { useBillingEnabled } from "@/features/billing/hooks/useBillingEnabled";
import { FREE_PLAN_ID } from "@/features/billing/types/billing";
import { billingRejection } from "@/features/billing/utils/billingErrors";
import { platformOrgsApi } from "@/features/platform/api/systemDirectoryApi";
import { BillingTermsPointer } from "@/features/platform/components/BillingTermsPointer";
import { MAX_SLUG_LENGTH, MIN_SLUG_LENGTH, toSlug, toSlugDraft } from "@/shared/utils/slug";

interface Props {
  onClose: () => void;
  onCreated: () => void;
}

const PLAN_OPTIONS = [
  { value: FREE_PLAN_ID, label: "Free" },
  { value: "pro", label: "Pro" },
  { value: "team", label: "Team" },
  { value: "business", label: "Business" },
  { value: "enterprise", label: "Enterprise" },
];

export function CreateOrganizationDialog({ onClose, onCreated }: Props) {
  const [name, setName] = useState("");
  const [slug, setSlug] = useState("");
  const [slugEdited, setSlugEdited] = useState(false);
  const [ownerEmail, setOwnerEmail] = useState("");
  const [plan, setPlan] = useState<string>(FREE_PLAN_ID);
  const [domain, setDomain] = useState("");
  const [submitting, setSubmitting] = useState(false);
  // With billing on every organization starts on Free; the server refuses any other plan.
  const planLocked = useBillingEnabled() === true;
  const effectivePlan = planLocked ? FREE_PLAN_ID : plan;

  const shownSlug = slugEdited ? slug : toSlug(name);
  const effectiveSlug = toSlug(shownSlug);
  const canSubmit =
    name.trim().length > 0 &&
    effectiveSlug.length >= MIN_SLUG_LENGTH &&
    ownerEmail.trim().includes("@");

  const handleSubmit = async () => {
    if (!canSubmit) return;
    setSubmitting(true);
    try {
      await platformOrgsApi.create({
        name: name.trim(),
        slug: effectiveSlug,
        ownerEmail: ownerEmail.trim(),
        plan: effectivePlan,
        domain: domain.trim(),
      });
      toast.success(`Created ${name.trim()}`);
      onCreated();
      onClose();
    } catch (error) {
      const message = friendlyErrorMessage(billingRejection(error, "Failed to create"));
      if (message) toast.error(message);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal onClose={onClose} closeDisabled={submitting} maxWidth="max-w-md">
      <ModalHeader
        title="New organization"
        description="Provisions a full workspace: owner membership, encryption key, default channel and agent."
      />

      <ModalBody>
        <div>
          <label htmlFor="org-create-name" className="block text-sm text-muted-foreground mb-1">
            Name
          </label>
          <Input
            id="org-create-name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            maxLength={255}
            placeholder="Acme Inc"
            disabled={submitting}
          />
        </div>

        <div>
          <label htmlFor="org-create-slug" className="block text-sm text-muted-foreground mb-1">
            Slug
          </label>
          <Input
            id="org-create-slug"
            value={shownSlug}
            onChange={(e) => {
              setSlugEdited(true);
              setSlug(toSlugDraft(e.target.value));
            }}
            maxLength={MAX_SLUG_LENGTH}
            placeholder="acme-inc"
            className="font-mono"
            disabled={submitting}
          />
          <p className="text-xs text-muted-foreground mt-1">
            Unique across the deployment. Lowercase letters, digits and hyphens.
          </p>
        </div>

        <div>
          <label htmlFor="org-create-owner" className="block text-sm text-muted-foreground mb-1">
            Owner email
          </label>
          <Input
            id="org-create-owner"
            type="email"
            value={ownerEmail}
            onChange={(e) => setOwnerEmail(e.target.value)}
            placeholder="owner@acme.com"
            disabled={submitting}
          />
          <p className="text-xs text-muted-foreground mt-1">
            Must be an existing active user. They become the org owner.
          </p>
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="block text-sm text-muted-foreground mb-1">Plan</label>
            <Select
              value={effectivePlan}
              onChange={setPlan}
              options={PLAN_OPTIONS}
              disabled={submitting || planLocked}
              ariaLabel="Plan"
            />
          </div>
          <div>
            <label htmlFor="org-create-domain" className="block text-sm text-muted-foreground mb-1">
              Domain (optional)
            </label>
            <Input
              id="org-create-domain"
              value={domain}
              onChange={(e) => setDomain(e.target.value)}
              placeholder="acme.com"
              className="font-mono"
              disabled={submitting}
            />
          </div>
          {planLocked && (
            <BillingTermsPointer
              lead="New organizations start on Free while billing is on. For another plan or higher limits,"
              onNavigate={onClose}
              className="col-span-2"
            />
          )}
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
          Create organization
        </Button>
      </ModalFooter>
    </Modal>
  );
}
