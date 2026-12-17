import { useMemo } from "react";
import { useTaskMetric } from "@/features/dashboard/hooks/useTaskMetric";
import type { DueGroupCounts, MetricProjectRef, WidgetFilters } from "@/features/dashboard/types";
import { splitDueGroups, type MyTaskGroups } from "@/features/dashboard/utils/myTasks";
import { effectiveDayKey } from "@/shared/utils/dateFormatting";

const MY_TASKS_FILTERS: WidgetFilters = {
  projects: "all",
  projectIds: [],
  people: "me",
  sprint: "any",
};
const NO_COUNTS: DueGroupCounts = { overdue: 0, dueToday: 0, upcoming: 0 };
const NO_PROJECTS: Record<string, MetricProjectRef> = {};

/** Rows per group the widget, the stat card and the greeting share, so they share one request. */
const MY_TASKS_ROWS = 8;
/** Rows per group the full list shows. */
export const MY_TASKS_DIALOG_ROWS = 50;

export interface MyTasks extends MyTaskGroups {
  counts: DueGroupCounts;
  totalCount: number;
  projects: Record<string, MetricProjectRef>;
  loading: boolean;
  failed: boolean;
}

/** The viewer's open tasks by due date, counted on the server whatever the organization's size. */
export function useMyTasks(rows: number = MY_TASKS_ROWS): MyTasks {
  const { data, loading, failed } = useTaskMetric("my-tasks", "due_groups", MY_TASKS_FILTERS, rows);

  return useMemo(() => {
    const counts = data?.dueGroups ?? NO_COUNTS;
    return {
      ...splitDueGroups(data?.items ?? [], effectiveDayKey(new Date())),
      counts,
      totalCount: counts.overdue + counts.dueToday + counts.upcoming,
      projects: data?.projects ?? NO_PROJECTS,
      loading,
      failed,
    };
  }, [data, loading, failed]);
}
