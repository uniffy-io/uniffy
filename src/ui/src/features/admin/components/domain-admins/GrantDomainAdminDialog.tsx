import { useId, useState } from "react";
import { Modal, ModalBody, ModalFooter, ModalHeader } from "@/components/ui/modal";
import { Button } from "@/components/ui/button";
import { Select, type SelectOption } from "@/components/ui/select";
import { SubjectSelect } from "@/components/subject";
import { DomainType } from "@uniffy/proto/common/v1/common_pb";
import type { Subject } from "@/components/subject/types";

const DOMAIN_OPTIONS: SelectOption<number>[] = [
  { value: DomainType.CHAT, label: "Chat" },
  { value: DomainType.FILES, label: "Files" },
  { value: DomainType.NOTES, label: "Notes" },
  { value: DomainType.CALENDAR, label: "Calendar" },
  { value: DomainType.PROJECTS, label: "Projects" },
  { value: DomainType.AGENTS, label: "Agents" },
];

interface GrantDomainAdminDialogProps {
  open: boolean;
  onClose: () => void;
  onGrant: (userId: string, domain: number) => Promise<void>;
  preselectedDomain?: number;
}

export function GrantDomainAdminDialog({
  open,
  onClose,
  onGrant,
  preselectedDomain,
}: GrantDomainAdminDialogProps) {
  const [selectedUser, setSelectedUser] = useState<Subject | null>(null);
  const [selectedDomain, setSelectedDomain] = useState<number>(
    preselectedDomain ?? DomainType.CHAT,
  );
  const [submitting, setSubmitting] = useState(false);
  const userFieldId = useId();

  const handleGrant = async () => {
    if (!selectedUser) return;
    setSubmitting(true);
    try {
      await onGrant(selectedUser.id, selectedDomain);
      handleClose();
    } finally {
      setSubmitting(false);
    }
  };

  const handleClose = () => {
    setSelectedUser(null);
    setSelectedDomain(preselectedDomain ?? DomainType.CHAT);
    onClose();
  };

  if (!open) return null;

  return (
    <Modal onClose={handleClose} closeDisabled={submitting} maxWidth="max-w-md">
      <ModalHeader
        title="Grant domain admin"
        description="Domain admins manage one domain across the organization. They gain no access to other members' content."
      />

      <ModalBody>
        <div>
          <label htmlFor={userFieldId} className="block text-sm text-muted-foreground mb-1">
            User
          </label>
          <SubjectSelect
            id={userFieldId}
            value={selectedUser}
            onChange={setSelectedUser}
            placeholder="Select a user..."
            clearLabel="Pick another user"
            disabled={submitting}
          />
        </div>

        <div>
          <label className="block text-sm text-muted-foreground mb-1">Domain</label>
          <Select value={selectedDomain} onChange={setSelectedDomain} options={DOMAIN_OPTIONS} />
        </div>
      </ModalBody>

      <ModalFooter>
        <Button variant="ghost" onClick={handleClose} disabled={submitting}>
          Cancel
        </Button>
        <Button onClick={handleGrant} disabled={!selectedUser || submitting}>
          {submitting ? "Granting..." : "Grant admin"}
        </Button>
      </ModalFooter>
    </Modal>
  );
}
