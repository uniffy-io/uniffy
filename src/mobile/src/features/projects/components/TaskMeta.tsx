import React from "react";
import { StyleSheet, View, useWindowDimensions } from "react-native";
import {
  ArrowElbowDownRight,
  ArrowsClockwise,
  ListChecks,
  Prohibit,
  Timer,
} from "phosphor-react-native";
import { AppText } from "@shared/components/AppText";
import { useTheme } from "@shared/hooks/useTheme";
import { readableTint } from "@theme/contrast";
import { SPACE } from "@theme/tokens";
import { TYPE } from "@theme/typography";
import { PriorityGlyph } from "@features/projects/components/PriorityGlyph";
import { getOptionById } from "@features/projects/projectsSerializer";
import type { PlainSelectOption, SerializedTask } from "@features/projects/projectsSerializer";
import { formatTaskDate } from "@features/projects/taskDates";
import { isTaskOverdue } from "@features/projects/taskFilters";
import { getTaskTypeConfig } from "@features/projects/taskTypes";
import { formatMinutes } from "@features/projects/timeFormatting";

const LINE_GAP = 2;

type TaskMetaProps = {
  task: SerializedTask;
  taskKey: string;
  priorityOptions: PlainSelectOption[];
  /** Resolved by the caller from the loaded task list, see `isTaskBlocked`. */
  blocked: boolean;
  /** `SLUG-12` of the parent. Leave it out where the row already sits under its parent. */
  parentKey?: string | null;
  subtasksDone?: number;
  subtaskTotal?: number;
  /**
   * `line` is one line of a row: facts come in order of weight, and those that do not fit are left
   * to the task itself. `card` has the few that decide what to do next.
   */
  layout: "line" | "card";
};

/**
 * The facts under a task title. In one place, so the board card, the table row and the backlog row
 * cannot drift apart.
 */
export function TaskMeta({
  task,
  taskKey,
  priorityOptions,
  blocked,
  parentKey,
  subtasksDone = 0,
  subtaskTotal = 0,
  layout,
}: TaskMetaProps) {
  const T = useTheme();
  const { fontScale } = useWindowDimensions();
  const line = layout === "line";
  const variant = line ? "footnote" : "caption";
  const priority = getOptionById(priorityOptions, task.priority);
  const TypeIcon = getTaskTypeConfig(task.taskType).Icon;
  const overdue = isTaskOverdue(task.dueDate, task.completedAt);
  const due = task.dueDate ? formatTaskDate(task.dueDate) : "";

  return (
    <View
      style={[
        styles.facts,
        line && {
          height: Math.ceil(TYPE.footnote.lineHeight * fontScale) + LINE_GAP * 2,
          overflow: "hidden",
        },
      ]}
    >
      <View style={styles.fact}>
        <TypeIcon size={14} color={T.textDim} />
        <AppText variant={variant} tone="secondary" style={styles.key}>
          {taskKey}
        </AppText>
      </View>
      {due ? (
        <View style={styles.fact}>
          <AppText variant={variant} tone={overdue ? "danger" : "secondary"}>
            {due}
          </AppText>
        </View>
      ) : null}
      {priority ? (
        <View style={styles.fact}>
          <PriorityGlyph priority={priority} size={14} />
          {line ? (
            <AppText variant={variant} tone="secondary">
              {priority.label}
            </AppText>
          ) : null}
        </View>
      ) : null}
      {blocked ? (
        <View style={styles.fact}>
          <Prohibit size={14} color={T.orange} />
          <AppText variant={variant} style={{ color: T.orange }}>
            Blocked
          </AppText>
        </View>
      ) : null}
      {line && parentKey ? (
        <View style={styles.fact}>
          <ArrowElbowDownRight size={14} color={T.textDim} />
          <AppText variant={variant} tone="secondary" style={styles.key}>
            {parentKey}
          </AppText>
        </View>
      ) : null}
      {subtaskTotal > 0 ? (
        <View style={styles.fact}>
          <ListChecks size={14} color={subtasksDone === subtaskTotal ? T.green : T.textDim} />
          <AppText variant={variant} tone="secondary">
            {`${subtasksDone}/${subtaskTotal}`}
          </AppText>
        </View>
      ) : null}
      {line && task.estimatedMinutes ? (
        <View style={styles.fact}>
          <Timer size={14} color={T.textDim} />
          <AppText variant={variant} tone="secondary">
            {formatMinutes(task.estimatedMinutes)}
          </AppText>
        </View>
      ) : null}
      {line && task.recurrenceRule ? (
        <View style={styles.fact}>
          <ArrowsClockwise size={14} color={T.textDim} />
        </View>
      ) : null}
      {line
        ? task.tags.map((tag) => (
            <View key={tag.id} style={styles.fact}>
              <View style={[styles.dot, { backgroundColor: readableTint(tag.color, T).fg }]} />
              <AppText variant={variant} tone="secondary" numberOfLines={1} style={styles.tag}>
                {tag.name}
              </AppText>
            </View>
          ))
        : null}
    </View>
  );
}

/** What a screen reader says after the title of a task. */
export function spokenTaskFacts({
  task,
  taskKey,
  status,
  priorityOptions,
  blocked,
  subtasksDone = 0,
  subtaskTotal = 0,
}: {
  task: SerializedTask;
  taskKey: string;
  status: PlainSelectOption | undefined;
  priorityOptions: PlainSelectOption[];
  blocked: boolean;
  subtasksDone?: number;
  subtaskTotal?: number;
}): string {
  const priority = getOptionById(priorityOptions, task.priority);
  const due = task.dueDate ? formatTaskDate(task.dueDate) : "";
  return [
    status?.label,
    taskKey,
    due
      ? `${isTaskOverdue(task.dueDate, task.completedAt) ? "overdue since" : "due"} ${due}`
      : null,
    priority ? `priority ${priority.label}` : null,
    blocked ? "blocked" : null,
    subtaskTotal > 0 ? `${subtasksDone} of ${subtaskTotal} subtasks done` : null,
    ...task.tags.map((tag) => tag.name),
  ]
    .filter(Boolean)
    .join(", ");
}

const styles = StyleSheet.create({
  facts: { flexDirection: "row", flexWrap: "wrap", columnGap: 10 },
  fact: {
    flexDirection: "row",
    alignItems: "center",
    gap: SPACE.xs,
    maxWidth: "100%",
    paddingVertical: LINE_GAP,
  },
  key: { fontVariant: ["tabular-nums"] },
  dot: { width: 8, height: 8, borderRadius: 4 },
  tag: { flexShrink: 1 },
});
