import { useMemo, useRef, useState } from "react";
import { SubjectPicker, SubjectChip, useSubjectResolver, type Subject } from "@/components/subject";
import { attendeeChipSubject } from "@/features/calendar/components/modals/attendeeChipSubject";
import type { Attendee } from "@/features/calendar/types";

interface AttendeesSelectorProps {
  attendees: Attendee[];
  onAdd: (member: { userId: string; displayName: string; email: string }) => void;
  onRemove: (userId: string) => void;
}

export function AttendeesSelector({ attendees, onAdd, onRemove }: AttendeesSelectorProps) {
  const [isPickerOpen, setIsPickerOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const existingIds = attendees.map((a) => a.id);

  const { subjects: resolvedSubjects } = useSubjectResolver(existingIds);
  const resolvedById = useMemo(
    () => new Map(resolvedSubjects.map((subject) => [subject.id, subject])),
    [resolvedSubjects],
  );

  const handleSelect = (_ids: string[], subjects: Subject[]) => {
    const subject = subjects[0];
    if (!subject || existingIds.includes(subject.id)) return;
    onAdd({
      userId: subject.id,
      displayName: subject.name,
      email: subject.email || "",
    });
  };

  return (
    <div className="space-y-2">
      <button
        ref={triggerRef}
        type="button"
        onClick={() => setIsPickerOpen((open) => !open)}
        aria-expanded={isPickerOpen}
        className="w-full pl-3 pr-3 py-1.5 text-sm text-left bg-muted/50 border border-border rounded-md text-muted-foreground hover:bg-muted transition-colors"
      >
        Add people, teams or groups...
      </button>
      {isPickerOpen && (
        <SubjectPicker
          mode="single"
          subjectTypes="all"
          value={existingIds}
          onChange={handleSelect}
          anchorRef={triggerRef}
          onClose={() => setIsPickerOpen(false)}
          placeholder="Search people, teams or groups..."
          align="left"
          matchAnchorWidth
          showSelf
        />
      )}

      {attendees.length > 0 && (
        <div className="flex flex-wrap gap-2 mt-2">
          {attendees.map((attendee) => (
            <SubjectChip
              key={attendee.id}
              subject={attendeeChipSubject(attendee, resolvedById.get(attendee.id))}
              onRemove={() => onRemove(attendee.id)}
            />
          ))}
        </div>
      )}
    </div>
  );
}
