import React from "react";
import { CheckCircle, HourglassHigh, Lock, PaperPlaneTilt, XCircle } from "phosphor-react-native";
import type { Icon as PhosphorIcon } from "phosphor-react-native";
import { StatusPill } from "@shared/components/StatusPill";
import type { PillTone } from "@shared/components/StatusPill";
import type { SerializedTimesheetStatus } from "@features/projects/timeSerializer";
import type { SheetTone } from "@features/projects/timesheetStatus";

const ICON: Record<SerializedTimesheetStatus, PhosphorIcon> = {
  open: HourglassHigh,
  submitted: PaperPlaneTilt,
  approved: CheckCircle,
  rejected: XCircle,
};

const PILL_TONE: Record<SheetTone, PillTone> = {
  default: "neutral",
  info: "accent",
  success: "success",
  warning: "warning",
  danger: "danger",
};

/** Where a timesheet stands. */
export function SheetStatusChip({
  label,
  tone,
  status,
  locked = false,
  periodClosed = false,
  testID,
}: {
  label: string;
  tone: SheetTone;
  status: SerializedTimesheetStatus;
  locked?: boolean;
  periodClosed?: boolean;
  testID?: string;
}) {
  const icon = periodClosed || (locked && status === "open") ? Lock : ICON[status];
  return <StatusPill label={label} tone={PILL_TONE[tone]} icon={icon} testID={testID} />;
}
