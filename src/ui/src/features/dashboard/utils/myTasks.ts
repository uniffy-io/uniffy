import { calendarDayKey } from "@/shared/utils/dateFormatting";
import type { MetricTask } from "@/features/dashboard/types";

export interface MyTaskGroups {
  overdue: MetricTask[];
  dueToday: MetricTask[];
  /** Due after today first, then undated tasks. */
  upcoming: MetricTask[];
}

/**
 * Splits the server's due group rows against `todayKey` (the effective zone's `YYYY-MM-DD`, the
 * zone the request named). The server already orders each group, so the order is kept.
 */
export function splitDueGroups(items: readonly MetricTask[], todayKey: string): MyTaskGroups {
  const groups: MyTaskGroups = { overdue: [], dueToday: [], upcoming: [] };
  for (const item of items) {
    const due = item.dueDate ? calendarDayKey(item.dueDate) : null;
    if (due === null || due > todayKey) groups.upcoming.push(item);
    else if (due === todayKey) groups.dueToday.push(item);
    else groups.overdue.push(item);
  }
  return groups;
}
