import React from "react";
import { StyleSheet, View } from "react-native";
import { ArrowRight, CaretDown, CaretRight } from "phosphor-react-native";
import { AppText } from "@shared/components/AppText";
import { IconButton } from "@shared/components/IconButton";
import { ListRow } from "@shared/components/ListRow";
import { SelectMark } from "@shared/components/SelectMark";
import { Touch } from "@shared/components/Touch";
import { SubjectAvatarStack } from "@shared/directory/SubjectAvatarStack";
import { useTheme } from "@shared/hooks/useTheme";
import { perPlatform } from "@theme/platform";
import { SPACE, TOUCH } from "@theme/tokens";
import { StatusGlyph } from "@features/projects/components/StatusGlyph";
import { TaskMeta, spokenTaskFacts } from "@features/projects/components/TaskMeta";
import type { PlainSelectOption, SerializedTask } from "@features/projects/projectsSerializer";

const INDENT = 20;

type TaskTableRowProps = {
  task: SerializedTask;
  taskKey: string;
  /** 0 for a row in its group, 1 and deeper for subtasks shown under a parent. */
  depth?: number;
  status: PlainSelectOption | undefined;
  priorityOptions: PlainSelectOption[];
  selecting?: boolean;
  selected?: boolean;
  blocked: boolean;
  parentKey?: string | null;
  subtaskTotal: number;
  subtaskDone: number;
  /** Undefined when the row has nothing to expand. */
  expanded?: boolean;
  /** Opens the task, or picks it while tasks are being selected. */
  onPress: (taskId: string) => void;
  onToggleExpand?: (taskId: string) => void;
  /** Adds a button that moves the task to another sprint. */
  onMove?: (task: SerializedTask) => void;
};

/** A task in a list, at any depth of the outline. Primitives only, so the memo holds. */
export const TaskTableRow = React.memo(function TaskTableRow({
  task,
  taskKey,
  depth = 0,
  status,
  priorityOptions,
  selecting = false,
  selected = false,
  blocked,
  parentKey,
  subtaskTotal,
  subtaskDone,
  expanded,
  onPress,
  onToggleExpand,
  onMove,
}: TaskTableRowProps) {
  const T = useTheme();
  const expandable = expanded !== undefined;
  const Caret = expanded ? CaretDown : CaretRight;
  const subtasks = `${subtaskDone}/${subtaskTotal}`;
  const facts = spokenTaskFacts({
    task,
    taskKey,
    status,
    priorityOptions,
    blocked,
    subtasksDone: subtaskDone,
    subtaskTotal,
  });

  const toggle = expandable
    ? {
        label: `${expanded ? "Hide" : "Show"} subtasks, ${subtaskDone} of ${subtaskTotal} done`,
        onPress: () => onToggleExpand?.(task.id),
      }
    : null;
  const move = onMove
    ? { label: `Move ${task.title} to a sprint`, onPress: () => onMove(task) }
    : null;

  return (
    <View
      style={{
        paddingLeft: depth * INDENT,
        backgroundColor: selected ? T.accentSoft : T.pageBg,
      }}
    >
      <ListRow
        leading={
          selecting ? <SelectMark selected={selected} size={22} /> : <StatusGlyph status={status} />
        }
        title={task.title}
        titleLines={2}
        muted={!!task.completedAt}
        density="two"
        onPress={() => onPress(task.id)}
        accessibilityRole={selecting ? "checkbox" : "button"}
        checked={selecting ? selected : undefined}
        accessibilityLabel={`${task.title}, ${facts}`}
        spokenActions={[toggle, move].filter((action) => action !== null)}
        trailing={
          <>
            {toggle ? (
              <Touch
                borderless
                style={styles.expand}
                onPress={toggle.onPress}
                accessibilityRole="button"
                accessibilityState={{ expanded }}
                accessibilityLabel={toggle.label}
              >
                <AppText variant="footnote" tone="secondary">
                  {subtasks}
                </AppText>
                <Caret key={expanded ? "down" : "right"} size={16} color={T.textDim} />
              </Touch>
            ) : null}
            <SubjectAvatarStack subjectIds={task.assigneeIds} size={28} max={2} />
            {move ? (
              <IconButton
                icon={ArrowRight}
                iconSize={20}
                tone="secondary"
                {...move}
                style={styles.move}
              />
            ) : null}
          </>
        }
      >
        <TaskMeta
          task={task}
          taskKey={taskKey}
          priorityOptions={priorityOptions}
          blocked={blocked}
          parentKey={parentKey}
          subtasksDone={subtaskDone}
          subtaskTotal={expandable ? 0 : subtaskTotal}
          layout="line"
        />
      </ListRow>
    </View>
  );
});

const styles = StyleSheet.create({
  expand: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "flex-end",
    gap: SPACE.xs,
    minWidth: perPlatform(TOUCH),
    minHeight: perPlatform(TOUCH),
    marginVertical: -SPACE.sm,
  },
  // Lines the arrow up with the margin. The target reaches to the edge of the screen.
  move: { marginHorizontal: -SPACE.md, marginVertical: -SPACE.sm },
});
