import React from "react";
import type { AttendeeStatus } from "@uniffy/proto/cal/v1/calendar_pb";
import { RSVP_OPTIONS } from "@features/calendar/rsvp";
import { SegmentedControl } from "@shared/components/SegmentedControl";

const SEGMENTS = RSVP_OPTIONS.map(({ status, label }) => ({ value: status as string, label }));

/** The answer to an invitation. Nothing is chosen until there is one. */
export function RsvpControl({
  status,
  disabled = false,
  onRespond,
}: {
  status: string;
  disabled?: boolean;
  onRespond: (status: AttendeeStatus) => void;
}) {
  return (
    <SegmentedControl
      items={SEGMENTS}
      value={status}
      accessibilityLabel="Your answer"
      onChange={(next) => {
        const option = RSVP_OPTIONS.find((candidate) => candidate.status === next);
        if (option && next !== status && !disabled) onRespond(option.proto);
      }}
    />
  );
}
