import type { SelectOption } from "@/components/ui/select";

const PRESET_GRACE_DAYS = [0, 1, 3, 7, 14, 21, 30];

export const SERVER_DEFAULT_GRACE = "server-default";

/** A day count the operator pins, or the server's own setting, which follows its environment. */
export type GraceChoice = number | typeof SERVER_DEFAULT_GRACE;

export interface GraceSetting {
  days: number;
  /** "deployment" once an operator pinned a value; "env" or "default" otherwise. */
  source: string;
  /** What applies without the operator's value. */
  serverDefaultDays: number;
}

function graceDaysLabel(days: number): string {
  if (days === 0) return "No grace period";
  return days === 1 ? "1 day" : `${days} days`;
}

export function graceChoice(setting: GraceSetting | undefined): GraceChoice | undefined {
  if (!setting) return undefined;
  return setting.source === "deployment" ? setting.days : SERVER_DEFAULT_GRACE;
}

/** The server's own setting first, then the presets plus any pinned value outside them. */
export function accountDeletionGraceOptions(
  setting: GraceSetting | undefined,
): SelectOption<GraceChoice>[] {
  const days = new Set(PRESET_GRACE_DAYS);
  if (setting?.source === "deployment") days.add(setting.days);
  const serverDefault = setting
    ? `Server default (${graceDaysLabel(setting.serverDefaultDays).toLowerCase()})`
    : "Server default";
  return [
    { value: SERVER_DEFAULT_GRACE, label: serverDefault },
    ...[...days].sort((a, b) => a - b).map((value) => ({ value, label: graceDaysLabel(value) })),
  ];
}
