import React from "react";
import { StyleSheet, View } from "react-native";
import { CaretDown, CaretRight, CheckCircle, Play } from "phosphor-react-native";
import { AppText } from "@shared/components/AppText";
import { Button } from "@shared/components/Button";
import { HEADER_ICONS } from "@shared/components/headerIcons";
import { IconButton } from "@shared/components/IconButton";
import { RowsEnd } from "@shared/components/Rows";
import { StatusPill } from "@shared/components/StatusPill";
import type { PillTone } from "@shared/components/StatusPill";
import { Touch } from "@shared/components/Touch";
import { useTheme } from "@shared/hooks/useTheme";
import { GUTTER, SPACE } from "@theme/tokens";
import { ProgressBar } from "@shared/components/ProgressBar";
import { SPRINT_STATUS_LABEL } from "@features/projects/projectsSerializer";
import type { SerializedSprint, SerializedTask } from "@features/projects/projectsSerializer";
import { formatDateSpan } from "@features/projects/taskDates";
import { formatMinutes } from "@features/projects/timeFormatting";

export const SPRINT_TONE: Record<SerializedSprint["status"], PillTone> = {
  active: "success",
  planned: "info",
  closed: "neutral",
};

type SprintHeaderProps = {
  sprint: SerializedSprint;
  tasks: SerializedTask[];
  collapsed: boolean;
  busy: boolean;
  onToggle: () => void;
  /** The step this sprint takes next, given to the one sprint whose turn it is. */
  onStart?: () => void;
  onComplete?: () => void;
  onMore?: () => void;
};

/** Names a sprint above its tasks, with its dates, its goal and how far it is. */
export function SprintHeader({
  sprint,
  tasks,
  collapsed,
  busy,
  onToggle,
  onStart,
  onComplete,
  onMore,
}: SprintHeaderProps) {
  const T = useTheme();
  const Caret = collapsed ? CaretRight : CaretDown;
  const done = tasks.filter((task) => !!task.completedAt).length;
  const estimated = tasks.reduce((sum, task) => sum + (task.estimatedMinutes ?? 0), 0);
  const spent = tasks.reduce((sum, task) => sum + (task.timeSpentMinutes ?? 0), 0);
  const facts = [
    formatDateSpan(sprint.startDate, sprint.endDate),
    tasks.length > 0
      ? `${done} of ${tasks.length} done`
      : // Subtasks are planned with their parent, so they are not listed here on their own.
        sprint.taskCount > 0
        ? `${sprint.taskCount} subtask${sprint.taskCount === 1 ? "" : "s"}`
        : "no tasks",
    estimated > 0 ? `${formatMinutes(spent)} of ${formatMinutes(estimated)}` : null,
  ]
    .filter(Boolean)
    .join(", ");
  const action = onStart
    ? { label: "Start sprint", icon: Play, onPress: onStart }
    : onComplete
      ? { label: "Complete sprint", icon: CheckCircle, onPress: onComplete }
      : null;

  return (
    <>
      <RowsEnd />
      <View style={styles.wrap}>
        <View style={styles.top}>
          <Touch
            style={styles.toggle}
            onPress={onToggle}
            accessibilityRole="button"
            accessibilityState={{ expanded: !collapsed }}
            accessibilityLabel={[
              sprint.name,
              SPRINT_STATUS_LABEL[sprint.status],
              sprint.goal,
              facts,
            ]
              .filter(Boolean)
              .join(", ")}
          >
            <View style={styles.nameLine}>
              <View style={styles.caret}>
                <Caret key={collapsed ? "right" : "down"} size={18} color={T.textDim} />
              </View>
              <AppText variant="headline" numberOfLines={2} style={styles.name}>
                {sprint.name}
              </AppText>
              <StatusPill
                label={SPRINT_STATUS_LABEL[sprint.status]}
                tone={SPRINT_TONE[sprint.status]}
              />
            </View>
            {sprint.goal ? (
              <AppText variant="subhead" numberOfLines={2}>
                {sprint.goal}
              </AppText>
            ) : null}
            <AppText variant="footnote" tone="secondary">
              {facts}
            </AppText>
          </Touch>
          {onMore ? (
            <IconButton
              icon={HEADER_ICONS.more.Icon}
              tone="secondary"
              label={`More options for ${sprint.name}`}
              onPress={onMore}
              disabled={busy}
              style={styles.more}
            />
          ) : null}
        </View>
        {tasks.length > 0 ? <ProgressBar percent={(done / tasks.length) * 100} /> : null}
        {action ? (
          <Button
            size="small"
            kind="secondary"
            label={action.label}
            icon={action.icon}
            onPress={action.onPress}
            disabled={busy}
            accessibilityLabel={`${action.label}, ${sprint.name}`}
            style={styles.action}
          />
        ) : null}
      </View>
    </>
  );
}

const styles = StyleSheet.create({
  wrap: {
    gap: SPACE.md,
    paddingHorizontal: GUTTER,
    paddingTop: SPACE.xl,
    paddingBottom: SPACE.md,
  },
  top: { flexDirection: "row", alignItems: "flex-start", gap: SPACE.sm },
  toggle: { flex: 1, minWidth: 0, gap: SPACE.xs },
  nameLine: { flexDirection: "row", alignItems: "center", gap: SPACE.sm },
  caret: { flexShrink: 0 },
  name: { flexShrink: 1 },
  // Lines the dots up with the margin and with the name.
  more: { marginRight: -SPACE.md, marginTop: -SPACE.md },
  action: { alignSelf: "flex-start" },
});
