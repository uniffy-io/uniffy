import { useId, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Modal, ModalBody, ModalFooter, ModalHeader } from "@/components/ui/modal";
import { friendlyErrorMessage } from "@/config/errorMessages";
import { Select, type SelectOption } from "@/components/ui/select";
import type { SerializedGroupInfo } from "@/features/admin/store/adminSlice";
import { SubjectSelect, useSubjectResolver, type Subject } from "@/components/subject";

export interface TeamFormValues {
  name: string;
  description: string;
  leadUserId?: string;
  parentGroupId?: string;
  clearLead?: boolean;
  clearParentGroup?: boolean;
}

interface TeamFormModalProps {
  team?: SerializedGroupInfo | null;
  allTeams: SerializedGroupInfo[];
  onSave: (values: TeamFormValues) => Promise<void>;
  onClose: () => void;
}

export function TeamFormModal({ team, allTeams, onSave, onClose }: TeamFormModalProps) {
  const [name, setName] = useState(team?.name || "");
  const [description, setDescription] = useState(team?.description || "");
  const [leadUserId, setLeadUserId] = useState<string | null>(team?.leadUserId ?? null);
  const [parentGroupId, setParentGroupId] = useState<string>(team?.parentGroupId ?? "");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // The directory in the store is one page, so a picked lead may be missing from it.
  const [pickedLead, setPickedLead] = useState<Subject[]>([]);
  const { subjects: leadSubjects } = useSubjectResolver(leadUserId ? [leadUserId] : [], pickedLead);
  const leadFieldId = useId();

  const parentOptions: SelectOption[] = [
    { value: "", label: "No parent team" },
    ...allTeams.filter((t) => t.id !== team?.id).map((t) => ({ value: t.id, label: t.name })),
  ];

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();

    if (!name.trim()) {
      setError("Name is required");
      return;
    }

    setSaving(true);
    setError(null);

    try {
      await onSave({
        name: name.trim(),
        description: description.trim(),
        leadUserId: leadUserId ?? undefined,
        parentGroupId: parentGroupId || undefined,
        clearLead: Boolean(team?.leadUserId && !leadUserId),
        clearParentGroup: Boolean(team?.parentGroupId && !parentGroupId),
      });
      onClose();
    } catch (err) {
      // unwrap() rejects with a SerializedError plain object, not an Error.
      const raw = (err as { message?: string })?.message ?? String(err);
      setError(friendlyErrorMessage(raw) || "Failed to save team");
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal onClose={onClose} closeDisabled={saving} maxWidth="max-w-md">
      <form onSubmit={handleSubmit}>
        <ModalHeader
          title={team ? "Edit team" : "New team"}
          description={
            team
              ? undefined
              : "Teams show up in the people directory and can be mentioned anywhere with @."
          }
        />

        <ModalBody>
          {error && <div className="p-3 rounded-md text-sm status-error">{error}</div>}

          <div>
            <label className="block text-sm text-muted-foreground mb-1">Name</label>
            <Input
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Engineering"
            />
          </div>

          <div>
            <label className="block text-sm text-muted-foreground mb-1">
              Description (optional)
            </label>
            <Textarea
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="What this team does"
              rows={3}
            />
          </div>

          <div>
            <label htmlFor={leadFieldId} className="block text-sm text-muted-foreground mb-1">
              Team lead (optional)
            </label>
            <SubjectSelect
              id={leadFieldId}
              value={leadSubjects[0] ?? null}
              onChange={(subject) => {
                setPickedLead(subject ? [subject] : []);
                setLeadUserId(subject?.id ?? null);
              }}
              placeholder="Select a lead..."
              clearLabel="Clear team lead"
              showSelf
            />
          </div>

          <div>
            <label className="block text-sm text-muted-foreground mb-1">
              Parent team (optional)
            </label>
            <Select
              value={parentGroupId}
              onChange={setParentGroupId}
              options={parentOptions}
              ariaLabel="Parent team"
              menuMinWidth={200}
            />
          </div>
        </ModalBody>

        <ModalFooter>
          <Button type="button" variant="ghost" onClick={onClose} disabled={saving}>
            Cancel
          </Button>
          <Button type="submit" loading={saving} disabled={saving}>
            {saving ? "Saving..." : team ? "Save changes" : "Create team"}
          </Button>
        </ModalFooter>
      </form>
    </Modal>
  );
}
