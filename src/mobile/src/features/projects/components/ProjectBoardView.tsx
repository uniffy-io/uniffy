import React from "react";
import { ScrollView, StyleSheet, View, useWindowDimensions } from "react-native";
import type { NativeScrollEvent, NativeSyntheticEvent } from "react-native";
import Animated, { useAnimatedStyle, useSharedValue } from "react-native-reanimated";
import { Plus } from "phosphor-react-native";
import { AppText } from "@shared/components/AppText";
import { Button } from "@shared/components/Button";
import { selectAllLabel } from "@shared/components/menuItems";
import { SelectMark } from "@shared/components/SelectMark";
import { SurfaceLevelContext } from "@shared/components/surfaceLevel";
import { Touch } from "@shared/components/Touch";
import { SubjectAvatarStack } from "@shared/directory/SubjectAvatarStack";
import { useBottomInset } from "@shared/navigation/barInsets";
import { useTheme } from "@shared/hooks/useTheme";
import { perPlatform } from "@theme/platform";
import { GUTTER, SPACE, TOUCH } from "@theme/tokens";
import { cardsPerColumn, heightOfCards } from "@features/projects/boardPart";
import { DraggableTask } from "@features/projects/components/DraggableTask";
import { DragShift } from "@features/projects/components/DragShift";
import { StatusGlyph } from "@features/projects/components/StatusGlyph";
import { TaskMeta, spokenTaskFacts } from "@features/projects/components/TaskMeta";
import { getOptionById, taskCountLabel } from "@features/projects/projectsSerializer";
import { isTaskBlocked } from "@features/projects/taskRelations";
import { useNearCards } from "@features/projects/useNearCards";
import type { TaskDragController } from "@features/projects/useTaskDrag";
import type { TaskRelations } from "@features/projects/taskRelations";
import type { SerializedTask, PlainSelectOption } from "@features/projects/projectsSerializer";

/** Also the distance a card slides when the one next to it is lifted away. */
export const CARD_GAP = 8;

const COLUMN_GAP = 12;
const MAX_COLUMN = 300;
/** What stays in sight of the next column. */
const PEEK = 72;
const HEADER_HEIGHT = 44;
// A card with one line and no facts.
const LEAST_CARD_HEIGHT = 68;

type TaskCardProps = {
  task: SerializedTask;
  taskKey: string;
  status: PlainSelectOption | undefined;
  subtaskTotal: number;
  subtasksDone: number;
  blocked: boolean;
  priorityOptions: PlainSelectOption[];
  selecting: boolean;
  selected: boolean;
  onPress: (taskId: string) => void;
};

/** Primitives only, so the memo holds while the rest of the board changes. */
const TaskCard = React.memo(function TaskCard({
  task,
  taskKey,
  status,
  subtaskTotal,
  subtasksDone,
  blocked,
  priorityOptions,
  selecting,
  selected,
  onPress,
}: TaskCardProps) {
  const T = useTheme();
  const facts = { task, priorityOptions, blocked, subtasksDone, subtaskTotal, taskKey };

  return (
    <Touch
      style={[styles.card, { backgroundColor: selected ? T.accentSoft : T.surface }]}
      onPress={() => onPress(task.id)}
      accessibilityRole={selecting ? "checkbox" : "button"}
      accessibilityState={selecting ? { checked: selected } : undefined}
      accessibilityLabel={`${task.title}, ${spokenTaskFacts({ ...facts, status })}`}
    >
      <SurfaceLevelContext.Provider value="card">
        <View style={styles.titleLine}>
          <AppText
            variant="subhead"
            weight="semibold"
            tone={task.completedAt ? "secondary" : "primary"}
            numberOfLines={3}
            style={styles.title}
          >
            {task.title}
          </AppText>
          {selecting ? <SelectMark selected={selected} size={22} /> : null}
        </View>
        <View style={styles.footer}>
          <View style={styles.meta}>
            <TaskMeta {...facts} layout="card" />
          </View>
          <SubjectAvatarStack subjectIds={task.assigneeIds} size={24} max={2} />
        </View>
      </SurfaceLevelContext.Provider>
    </Touch>
  );
});

type ProjectBoardViewProps = {
  statusOptions: PlainSelectOption[];
  /** Built from every loaded task, not just the visible ones. */
  relations: TaskRelations;
  projectSlug: string;
  tasksFor: (statusId: string) => SerializedTask[];
  priorityOptions: PlainSelectOption[];
  selecting: boolean;
  selectedIds: string[];
  drag: TaskDragController;
  /** Drawn over the board in the drag layer's own coordinate space. */
  overlay?: React.ReactNode;
  onOpen: (taskId: string) => void;
  onToggleGroup: (statusId: string) => void;
  onAddTask: (statusId: string) => void;
};

/** Every visible task, subtasks included, as a card in its status column. */
export function ProjectBoardView({
  statusOptions: columns,
  relations,
  projectSlug,
  tasksFor,
  priorityOptions,
  selecting,
  selectedIds,
  drag,
  overlay,
  onOpen,
  onToggleGroup,
  onAddTask,
}: ProjectBoardViewProps) {
  const { width } = useWindowDimensions();
  const bottomPad = useBottomInset();
  const columnWidth = Math.min(MAX_COLUMN, width - PEEK);
  const dragging = drag.draggingId !== null;
  const card = {
    columnWidth: columnWidth + COLUMN_GAP,
    gap: CARD_GAP,
    leastHeight: LEAST_CARD_HEIGHT,
  };
  const near = useNearCards(card, drag.draggingId);
  const idsIn = near.firstCards(
    columns.map((status, column) => ({
      ids: tasksFor(status.id).map(({ id }) => id),
      reach: column < near.part.columns ? near.part.rows : 0,
    })),
    cardsPerColumn,
  );
  const pageHeight = Math.max(0, ...idsIn.map((ids) => heightOfCards(ids, near.heights, card)));

  // The names of the columns stay in sight while the cards scroll below them, so they are a strip
  // of their own that follows the board sideways.
  const boardX = useSharedValue(0);
  const stripStyle = useAnimatedStyle(() => ({ transform: [{ translateX: -boardX.get() }] }));
  const onHorizontalScroll = (event: NativeSyntheticEvent<NativeScrollEvent>) => {
    const { x } = event.nativeEvent.contentOffset;
    boardX.set(x);
    near.follow({ x });
    drag.horizontalScrollProps.onScroll(event);
  };
  const onVerticalScroll = (event: NativeSyntheticEvent<NativeScrollEvent>) => {
    const { y } = event.nativeEvent.contentOffset;
    near.follow({ y });
    drag.verticalScrollProps.onScroll(event);
  };

  return (
    <View style={styles.fill}>
      <View style={styles.stripClip}>
        <Animated.View style={[styles.strip, stripStyle]}>
          {columns.map((status) => {
            const tasks = tasksFor(status.id);
            const allSelected =
              tasks.length > 0 && tasks.every((task) => selectedIds.includes(task.id));
            return (
              <View key={status.id} style={[styles.columnHeader, { width: columnWidth }]}>
                <View style={styles.columnName} accessibilityRole="header">
                  <StatusGlyph status={status} size={20} />
                  <AppText
                    variant="subhead"
                    weight="semibold"
                    numberOfLines={1}
                    style={styles.columnTitle}
                  >
                    {status.label}
                  </AppText>
                  <AppText variant="footnote" tone="secondary">
                    {taskCountLabel(tasks)}
                  </AppText>
                </View>
                {selecting && tasks.length > 0 ? (
                  <Button
                    kind="plain"
                    size="small"
                    label={selectAllLabel(allSelected)}
                    onPress={() => onToggleGroup(status.id)}
                  />
                ) : null}
              </View>
            );
          })}
        </Animated.View>
      </View>

      <View style={styles.fill} {...drag.containerProps}>
        <ScrollView
          {...drag.verticalScrollProps}
          onScroll={onVerticalScroll}
          contentInsetAdjustmentBehavior="never"
          showsVerticalScrollIndicator={false}
          contentContainerStyle={styles.board}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="on-drag"
        >
          <ScrollView
            horizontal
            {...drag.horizontalScrollProps}
            onScroll={onHorizontalScroll}
            contentInsetAdjustmentBehavior="never"
            showsHorizontalScrollIndicator={false}
            // The last column would otherwise stop short of the left edge the others snap to.
            snapToOffsets={columns.map((_, index) => index * (columnWidth + COLUMN_GAP))}
            snapToEnd={false}
            decelerationRate="fast"
            contentContainerStyle={[styles.columns, { paddingBottom: bottomPad }]}
            keyboardShouldPersistTaps="handled"
          >
            {columns.map((status, column) => {
              const tasks = tasksFor(status.id);
              const ids = idsIn[column];
              return (
                <View
                  key={status.id}
                  onLayout={(event) =>
                    drag.registerGroup(status.id, { ...event.nativeEvent.layout })
                  }
                  style={{ width: columnWidth }}
                >
                  <View
                    style={styles.cards}
                    onLayout={(event) =>
                      drag.registerList(status.id, { ...event.nativeEvent.layout })
                    }
                  >
                    {near.pieces(ids, { height: pageHeight, start: 0 }).map((piece) => {
                      if ("height" in piece) {
                        return <View key={piece.key} style={{ height: piece.height }} />;
                      }
                      const { index } = piece;
                      const task = tasks[index];
                      const counts = relations.subtaskCounts.get(task.id);
                      return (
                        <DraggableTask
                          key={task.id}
                          gesture={drag.gestureFor(task.id)}
                          offset={drag.offsetFor(status.id, index)}
                          animate={dragging}
                          lifted={drag.draggingId === task.id}
                          onLayout={(event) => {
                            drag.registerItem(status.id, task.id, event);
                            near.measure(task.id, event.nativeEvent.layout.height);
                          }}
                          onUnmount={() => drag.unregisterItem(task.id)}
                        >
                          <TaskCard
                            task={task}
                            taskKey={`${projectSlug}-${task.number}`}
                            status={getOptionById(columns, task.status)}
                            subtaskTotal={counts?.total ?? 0}
                            subtasksDone={counts?.done ?? 0}
                            blocked={isTaskBlocked(task, relations.byId)}
                            priorityOptions={priorityOptions}
                            selecting={selecting}
                            selected={selectedIds.includes(task.id)}
                            onPress={onOpen}
                          />
                        </DraggableTask>
                      );
                    })}
                  </View>

                  {ids.length < tasks.length ? null : (
                    <DragShift offset={drag.tailOffsetFor(status.id)} animate={dragging}>
                      <AddTask status={status.label} onPress={() => onAddTask(status.id)} />
                    </DragShift>
                  )}
                </View>
              );
            })}
          </ScrollView>
        </ScrollView>
        {overlay}
      </View>
    </View>
  );
}

function AddTask({ status, onPress }: { status: string; onPress: () => void }) {
  const T = useTheme();
  return (
    <Touch
      style={styles.add}
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={`New task in ${status}`}
    >
      <Plus size={18} color={T.textDim} />
      <AppText variant="subhead" tone="secondary">
        New task
      </AppText>
    </Touch>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  stripClip: { overflow: "hidden" },
  strip: {
    flexDirection: "row",
    gap: COLUMN_GAP,
    paddingHorizontal: GUTTER,
    minHeight: HEADER_HEIGHT,
  },
  columnHeader: { flexDirection: "row", alignItems: "center", gap: SPACE.sm },
  columnName: {
    flex: 1,
    minWidth: 0,
    flexDirection: "row",
    alignItems: "center",
    gap: SPACE.sm,
    paddingLeft: SPACE.xs,
  },
  columnTitle: { flexShrink: 1 },
  // A drag may end below the last card, so the board is never shorter than the screen.
  board: { flexGrow: 1 },
  columns: { paddingHorizontal: GUTTER, gap: COLUMN_GAP },
  cards: { gap: CARD_GAP },
  card: { borderRadius: 16, borderCurve: "continuous", padding: SPACE.md, gap: SPACE.sm },
  titleLine: { flexDirection: "row", alignItems: "flex-start", gap: SPACE.sm },
  title: { flex: 1 },
  footer: { flexDirection: "row", alignItems: "flex-end", gap: SPACE.sm },
  meta: { flex: 1, minWidth: 0 },
  add: {
    flexDirection: "row",
    alignItems: "center",
    gap: SPACE.sm,
    minHeight: perPlatform(TOUCH),
    paddingHorizontal: SPACE.md,
    borderRadius: 12,
  },
});
