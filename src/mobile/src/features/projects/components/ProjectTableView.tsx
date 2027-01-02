import React, { useRef, useState } from "react";
import { ScrollView, StyleSheet, View } from "react-native";
import type { LayoutChangeEvent } from "react-native";
import { Kanban, Plus } from "phosphor-react-native";
import { EmptyState } from "@shared/components/EmptyState";
import { ListRow } from "@shared/components/ListRow";
import { selectAllLabel } from "@shared/components/menuItems";
import { NoMatches } from "@shared/components/NoMatches";
import { SectionHeader } from "@shared/components/SectionHeader";
import { useScreenScroll } from "@shared/components/screenState";
import { useBottomInset } from "@shared/navigation/barInsets";
import { useTheme } from "@shared/hooks/useTheme";
import { isIOS } from "@theme/platform";
import { DraggableTask } from "@features/projects/components/DraggableTask";
import { DragShift } from "@features/projects/components/DragShift";
import { TaskTableRow } from "@features/projects/components/TaskTableRow";
import { TaskSubtaskRows } from "@features/projects/components/TaskSubtaskRows";
import { getOptionById } from "@features/projects/projectsSerializer";
import { isTaskBlocked, parentKeyOf } from "@features/projects/taskRelations";
import { useHeaderInset } from "@features/projects/useHeaderInset";
import type { Rect, TaskDragController } from "@features/projects/useTaskDrag";
import type { TaskGroup } from "@features/projects/taskGrouping";
import type { TaskRelations } from "@features/projects/taskRelations";
import type { PlainSelectOption } from "@features/projects/projectsSerializer";

type ProjectTableViewProps = {
  controlRow: React.ReactElement;
  /** A line about the result, above the first group. */
  note?: React.ReactElement | null;
  groups: TaskGroup[];
  /** Built from every loaded task, not just the visible ones. */
  relations: TaskRelations;
  projectSlug: string;
  statusOptions: PlainSelectOption[];
  priorityOptions: PlainSelectOption[];
  narrowed: boolean;
  /** Said when the search and the filters leave nothing. */
  noMatches: string;
  /** Rows nest under their parents; off while a search or filter lists matches flat. */
  outline: boolean;
  empty: boolean;
  selecting: boolean;
  selectedIds: string[];
  /** Group keys whose rows are folded away. */
  collapsed: string[];
  /** Task ids whose subtasks are shown. */
  expanded: string[];
  drag: TaskDragController;
  /** Drawn over the list in the drag layer's own coordinate space. */
  overlay?: React.ReactNode;
  onOpen: (taskId: string) => void;
  onToggleGroup: (groupKey: string) => void;
  onToggleCollapsed: (groupKey: string) => void;
  onToggleExpand: (taskId: string) => void;
  onAddTask: () => void;
};

export function ProjectTableView({
  controlRow,
  note,
  groups,
  relations,
  projectSlug,
  statusOptions,
  priorityOptions,
  narrowed,
  noMatches,
  outline,
  empty,
  selecting,
  selectedIds,
  collapsed,
  expanded,
  drag,
  overlay,
  onOpen,
  onToggleGroup,
  onToggleCollapsed,
  onToggleExpand,
  onAddTask,
}: ProjectTableViewProps) {
  const T = useTheme();
  const insetTop = useHeaderInset();
  // Every change of `contentOffset` scrolls, so it stays as it is once the person has moved the list.
  const [moved, setMoved] = useState(false);
  const [startInset, setStartInset] = useState(insetTop);
  if (!moved && startInset !== insetTop) setStartInset(insetTop);
  const bottomPad = useBottomInset();
  const onScroll = useScreenScroll(drag.verticalScrollProps.onScroll);
  const dragging = drag.draggingId !== null;
  // A task listed under several groups (two assignees, two tags) registers only its first row:
  // the drag layer keys rows by task id, and those groupings never drag anyway.
  const firstGroupOf = new Map<string, string>();
  for (const group of groups) {
    for (const task of group.tasks)
      if (!firstGroupOf.has(task.id)) firstGroupOf.set(task.id, group.key);
  }

  // Only a direct child of a scroll view can stick, so a header and its rows are two blocks here,
  // while the drag layer knows them as one group.
  const headerHeights = useRef(new Map<string, number>());
  const rowBlocks = useRef(new Map<string, Rect>());
  const registerGroup = (key: string) => {
    const header = headerHeights.current.get(key);
    const rows = rowBlocks.current.get(key);
    if (header === undefined || !rows) return;
    drag.registerGroup(key, { ...rows, y: rows.y - header, height: rows.height + header });
    drag.registerList(key, { ...rows, x: 0, y: header });
  };

  const blocks: React.ReactElement[] = [
    <React.Fragment key="controls">
      {controlRow}
      {note}
    </React.Fragment>,
  ];
  const stickyIndices: number[] = [];

  for (const group of empty ? [] : groups) {
    // A group that takes drops keeps its header even with nothing in it - a status you cannot drop
    // into is a status you can never move the last task back out of. Search results are the one
    // exception: there an empty group is just noise.
    if (group.tasks.length === 0 && narrowed) continue;
    const isCollapsed = collapsed.includes(group.key);
    stickyIndices.push(blocks.length);
    blocks.push(
      <DragShift
        key={`header:${group.key}`}
        offset={drag.groupOffsetFor(group.key)}
        animate={dragging}
        onLayout={(event: LayoutChangeEvent) => {
          headerHeights.current.set(group.key, event.nativeEvent.layout.height);
          registerGroup(group.key);
        }}
      >
        <SectionHeader
          title={group.label}
          count={group.tasks.length}
          collapsed={isCollapsed}
          onToggle={() => onToggleCollapsed(group.key)}
          action={
            selecting && group.tasks.length > 0
              ? {
                  label: selectAllLabel(group.tasks.every((task) => selectedIds.includes(task.id))),
                  onPress: () => onToggleGroup(group.key),
                }
              : undefined
          }
          style={{ backgroundColor: T.pageBg }}
        />
      </DragShift>,
      // There even when it is folded, so the group stays a drop target with its rows away.
      <DragShift
        key={`rows:${group.key}`}
        offset={drag.groupOffsetFor(group.key)}
        animate={dragging}
        onLayout={(event) => {
          rowBlocks.current.set(group.key, { ...event.nativeEvent.layout });
          registerGroup(group.key);
        }}
        onUnmount={() => {
          drag.unregisterGroup(group.key);
          drag.unregisterList(group.key);
        }}
      >
        {isCollapsed
          ? null
          : group.tasks.map((task, index) => {
              const counts = relations.subtaskCounts.get(task.id);
              const canExpand = outline && !!counts;
              const isExpanded = canExpand && expanded.includes(task.id);
              return (
                <DraggableTask
                  key={task.id}
                  gesture={drag.gestureFor(task.id)}
                  offset={drag.offsetFor(group.key, index)}
                  animate={dragging}
                  lifted={drag.draggingId === task.id}
                  onLayout={(event) => {
                    if (firstGroupOf.get(task.id) === group.key) {
                      drag.registerItem(group.key, task.id, event);
                    }
                  }}
                  onUnmount={() => {
                    if (firstGroupOf.get(task.id) === group.key) drag.unregisterItem(task.id);
                  }}
                  trailing={
                    isExpanded ? (
                      <TaskSubtaskRows
                        parentId={task.id}
                        depth={1}
                        relations={relations}
                        projectSlug={projectSlug}
                        statusOptions={statusOptions}
                        priorityOptions={priorityOptions}
                        selecting={selecting}
                        selectedIds={selectedIds}
                        expanded={expanded}
                        onOpen={onOpen}
                        onToggleExpand={onToggleExpand}
                      />
                    ) : null
                  }
                >
                  <TaskTableRow
                    task={task}
                    taskKey={`${projectSlug}-${task.number}`}
                    depth={0}
                    status={getOptionById(statusOptions, task.status)}
                    priorityOptions={priorityOptions}
                    selecting={selecting}
                    selected={selectedIds.includes(task.id)}
                    blocked={isTaskBlocked(task, relations.byId)}
                    parentKey={outline ? null : parentKeyOf(task, relations.byId, projectSlug)}
                    subtaskTotal={counts?.total ?? 0}
                    subtaskDone={counts?.done ?? 0}
                    expanded={canExpand ? isExpanded : undefined}
                    onPress={onOpen}
                    onToggleExpand={onToggleExpand}
                  />
                </DraggableTask>
              );
            })}
      </DragShift>,
    );
  }

  if (empty) {
    blocks.push(
      narrowed ? (
        <NoMatches key="empty" text={noMatches} />
      ) : (
        <EmptyState
          key="empty"
          icon={Kanban}
          title="No tasks yet"
          text="Add the first one to start this project."
          action={{ label: "New task", onPress: onAddTask }}
        />
      ),
    );
  } else if (!narrowed && !selecting) {
    // No shift: whatever a group above gives up, another takes, so the end of the list never moves.
    blocks.push(
      <ListRow
        key="add"
        icon={Plus}
        title="New task"
        muted
        separator={false}
        onPress={onAddTask}
      />,
    );
  }

  return (
    <View style={styles.fill} {...drag.containerProps}>
      <ScrollView
        {...drag.verticalScrollProps}
        onScroll={onScroll}
        onScrollBeginDrag={() => setMoved(true)}
        stickyHeaderIndices={stickyIndices}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode={isIOS ? "interactive" : "on-drag"}
        indicatorStyle={T.isDark ? "white" : "black"}
        // Sticky headers know this inset, and not the one the system would add on its own. They
        // would stick under the transparent header.
        contentInsetAdjustmentBehavior="never"
        automaticallyAdjustsScrollIndicatorInsets={false}
        contentInset={{ top: insetTop }}
        contentOffset={isIOS ? { x: 0, y: -startInset } : undefined}
        scrollIndicatorInsets={{ top: insetTop }}
        contentContainerStyle={{ flexGrow: 1, paddingBottom: bottomPad }}
      >
        {blocks}
      </ScrollView>
      {overlay}
    </View>
  );
}

const styles = StyleSheet.create({ fill: { flex: 1 } });
