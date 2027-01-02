import React from "react";
import { StyleSheet } from "react-native";
import Animated from "react-native-reanimated";
import { AppText } from "@shared/components/AppText";
import { SurfaceLevelContext } from "@shared/components/surfaceLevel";
import { useTheme } from "@shared/hooks/useTheme";
import { floatingShadow } from "@theme/shadow";
import { SPACE } from "@theme/tokens";
import { TaskMeta } from "@features/projects/components/TaskMeta";
import type { SerializedTask, PlainSelectOption } from "@features/projects/projectsSerializer";

/**
 * The card that rides the finger during a drag. It sits outside both scroll
 * views so it keeps following the finger while the board scrolls underneath.
 */
export function TaskDragPreview({
  task,
  taskKey,
  priorityOptions,
  style,
}: {
  task: SerializedTask;
  taskKey: string;
  priorityOptions: PlainSelectOption[];
  style: object;
}) {
  const T = useTheme();

  return (
    <Animated.View
      style={[styles.preview, floatingShadow(6), { backgroundColor: T.surfaceHover }, style]}
      pointerEvents="none"
    >
      <SurfaceLevelContext.Provider value="raised">
        <AppText variant="subhead" weight="semibold" numberOfLines={2}>
          {task.title}
        </AppText>
        <TaskMeta
          task={task}
          taskKey={taskKey}
          priorityOptions={priorityOptions}
          blocked={false}
          layout="line"
        />
      </SurfaceLevelContext.Provider>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  preview: {
    position: "absolute",
    left: 0,
    top: 0,
    borderRadius: 16,
    borderCurve: "continuous",
    padding: SPACE.md,
    gap: SPACE.xs,
  },
});
