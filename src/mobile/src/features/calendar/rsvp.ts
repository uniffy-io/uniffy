import { AttendeeStatus } from "@uniffy/proto/cal/v1/calendar_pb";

export const RSVP_OPTIONS = [
  { status: "accepted", proto: AttendeeStatus.ACCEPTED, label: "Going" },
  { status: "tentative", proto: AttendeeStatus.TENTATIVE, label: "Maybe" },
  { status: "declined", proto: AttendeeStatus.DECLINED, label: "Decline" },
] as const;

/** The answer of an attendee as a word. */
export const RSVP_STATE: Record<
  string,
  { label: string; tone: "success" | "secondary" | "danger" }
> = {
  accepted: { label: "Going", tone: "success" },
  tentative: { label: "Maybe", tone: "secondary" },
  declined: { label: "Declined", tone: "danger" },
  pending: { label: "No answer", tone: "secondary" },
};
