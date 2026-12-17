import { useMemo } from "react";
import { format } from "date-fns";
import { fromZonedTime } from "date-fns-tz";
import { ChartLine } from "@phosphor-icons/react";
import { useAppSelector } from "@/app/hooks";
import { WidgetCard, EmptyWidget } from "@/features/dashboard/components/widgets/WidgetCard";
import { useBreakpoint } from "@/shared/hooks/useBreakpoint";
import { AreaChart, Area, Tooltip, XAxis } from "recharts";
import { selectRecentFiles, selectRecentFilesLoading } from "@/features/files/store/selectors";
import { fileActivityKey, useFileActivity } from "@/features/files/hooks/useFileActivity";
import { useNoteActivity } from "@/features/notes/hooks/useNoteActivity";
import { useTaskMetric } from "@/features/dashboard/hooks/useTaskMetric";
import type { WidgetFilters } from "@/features/dashboard/types";
import { effectiveDayKey, formatDateShort, parseCalendarDate } from "@/shared/utils/dateFormatting";
import { getEffectiveTimeZone } from "@/shared/utils/timezone";

const DAYS = 14;
const WEEK = 7;
const MY_TASKS: WidgetFilters = { projects: "all", projectIds: [], people: "me", sprint: "any" };

/** The last `days` calendar days of the effective zone, oldest first, with the instant each starts. */
function recentDays(todayKey: string, days: number): { key: string; start: Date }[] {
  const zone = getEffectiveTimeZone();
  const today = parseCalendarDate(todayKey);
  return Array.from({ length: days }, (_, index) => {
    const day = new Date(
      today.getFullYear(),
      today.getMonth(),
      today.getDate() - (days - 1 - index),
    );
    const key = format(day, "yyyy-MM-dd");
    return { key, start: fromZonedTime(`${key}T00:00:00`, zone) };
  });
}

export function PersonalAnalyticsWidget() {
  const { isMobile } = useBreakpoint();

  // The dashboard's one page of the most recently updated files; a new page means files
  // changed, so the counts are asked for again.
  const files = useAppSelector(selectRecentFiles);
  const filesLoading = useAppSelector(selectRecentFilesLoading);
  const filesKey = useMemo(() => fileActivityKey(files, filesLoading), [files, filesLoading]);

  // A note saved anywhere in this tab moves the newest update time and asks again.
  const notes = useAppSelector((state) => state.notes?.notes ?? {});
  const notesKey = useMemo(() => {
    let latest = 0;
    for (const note of Object.values(notes)) {
      latest = Math.max(latest, Number(note.updatedAt?.seconds ?? 0));
    }
    return latest;
  }, [notes]);

  const todayKey = effectiveDayKey(new Date());
  const days = useMemo(() => recentDays(todayKey, DAYS), [todayKey]);
  const dayStarts = useMemo(() => days.map((day) => day.start), [days]);
  const fileCounts = useFileActivity(dayStarts, filesKey);
  const noteCounts = useNoteActivity(dayStarts, notesKey);
  // Day by day in the effective zone, the same days as above; the default range covers them.
  const taskActivity = useTaskMetric("your-activity", "activity", MY_TASKS).data?.activity;

  const { chartData, weekSummary } = useMemo(() => {
    const tasksByDay = new Map((taskActivity ?? []).map((day) => [day.date, day]));
    const perDay = days.map((day, index) => ({
      key: day.key,
      notes: noteCounts?.[index] ?? 0,
      files: fileCounts?.[index] ?? 0,
      tasksUpdated: tasksByDay.get(day.key)?.updated ?? 0,
      tasksCompleted: tasksByDay.get(day.key)?.completed ?? 0,
    }));
    const thisWeek = perDay.slice(DAYS - WEEK);
    return {
      chartData: perDay.map((day) => ({
        name: formatDateShort(day.key),
        activity: day.notes + day.files + day.tasksUpdated,
      })),
      weekSummary: {
        notes: thisWeek.reduce((sum, day) => sum + day.notes, 0),
        tasks: thisWeek.reduce((sum, day) => sum + day.tasksCompleted, 0),
      },
    };
  }, [days, noteCounts, fileCounts, taskActivity]);

  const hasActivity = chartData.some((d) => d.activity > 0);

  if (isMobile) return null;

  return (
    <WidgetCard
      title="Your Activity"
      icon={ChartLine}
      colSpan={2}
      priority={3}
      subtitle="Last 14 days"
    >
      {!hasActivity ? (
        <EmptyWidget
          icon={ChartLine}
          title="No activity yet"
          description="Your activity chart will appear here as you use the workspace"
        />
      ) : (
        <div className="space-y-3">
          <div className="h-32">
            <AreaChart
              responsive
              style={{ width: "100%", height: "100%" }}
              data={chartData}
              margin={{ top: 4, right: 4, bottom: 0, left: 4 }}
            >
              <defs>
                <linearGradient id="activityGradient" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="5%" stopColor="hsl(var(--primary))" stopOpacity={0.3} />
                  <stop offset="95%" stopColor="hsl(var(--primary))" stopOpacity={0} />
                </linearGradient>
              </defs>
              <XAxis
                dataKey="name"
                tick={{ fontSize: 10, fill: "hsl(var(--muted-foreground))" }}
                tickLine={false}
                axisLine={false}
                interval="preserveStartEnd"
              />
              <Tooltip
                contentStyle={{
                  backgroundColor: "hsl(var(--card))",
                  border: "1px solid hsl(var(--border))",
                  borderRadius: "8px",
                  fontSize: "12px",
                  padding: "6px 10px",
                }}
                labelStyle={{
                  color: "hsl(var(--foreground))",
                  fontWeight: 600,
                }}
                itemStyle={{ color: "hsl(var(--muted-foreground))" }}
                formatter={(value) => [value as number, "Items"]}
              />
              <Area
                type="monotone"
                dataKey="activity"
                stroke="hsl(var(--primary))"
                strokeWidth={2}
                fill="url(#activityGradient)"
              />
            </AreaChart>
          </div>

          {(weekSummary.tasks > 0 || weekSummary.notes > 0) && (
            <p className="text-xs text-muted-foreground text-center">
              {weekSummary.tasks > 0 &&
                `${weekSummary.tasks} task${weekSummary.tasks !== 1 ? "s" : ""} completed`}
              {weekSummary.tasks > 0 && weekSummary.notes > 0 && " and "}
              {weekSummary.notes > 0 &&
                `${weekSummary.notes} note${weekSummary.notes !== 1 ? "s" : ""} edited`}
              {" this week"}
            </p>
          )}
        </div>
      )}
    </WidgetCard>
  );
}
