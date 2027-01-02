import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ScrollView, StyleSheet, View, useWindowDimensions } from "react-native";
import Animated, {
  runOnJS,
  runOnUI,
  scrollTo,
  useAnimatedRef,
  useAnimatedScrollHandler,
  useAnimatedStyle,
  useDerivedValue,
  useSharedValue,
} from "react-native-reanimated";
import type { DerivedValue, SharedValue } from "react-native-reanimated";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import { Path, Polygon } from "react-native-svg";
import {
  ArrowsOutLineHorizontal,
  CalendarBlank,
  CalendarCheck,
  CaretDown,
  CaretRight,
  Flag,
  Prohibit,
} from "phosphor-react-native";
import { AppText } from "@shared/components/AppText";
import { EmptyState } from "@shared/components/EmptyState";
import { FloatingControls } from "@shared/components/FloatingControls";
import { IconButton } from "@shared/components/IconButton";
import { SectionHeader } from "@shared/components/SectionHeader";
import { Touch } from "@shared/components/Touch";
import { usePopoverMenu } from "@shared/components/usePopoverMenu";
import { useBottomInset } from "@shared/navigation/barInsets";
import { useTheme } from "@shared/hooks/useTheme";
import { startOfToday } from "@shared/lib/dateFormatting";
import { addDays } from "@shared/lib/days";
import { withAlpha } from "@theme/colorUtils";
import { readableTint } from "@theme/contrast";
import { SPACE, TOUCH } from "@theme/tokens";
import { perPlatform } from "@theme/platform";
import { FONT, TYPE } from "@theme/typography";
import { getOptionById } from "@features/projects/projectsSerializer";
import type { PlainSelectOption, SerializedTask } from "@features/projects/projectsSerializer";
import { BacklogTaskRow } from "@features/projects/components/BacklogTaskRow";
import { StatusGlyph } from "@features/projects/components/StatusGlyph";
import { SvgTiles } from "@features/projects/components/SvgTiles";
import type { CanvasShape } from "@features/projects/components/SvgTiles";
import {
  HEADER_HEIGHT,
  LABEL_WIDTH,
  MONTH_BAND_HEIGHT,
  PERIOD_BAND_HEIGHT,
  ROW_HEIGHT,
  ZOOM_LEVELS,
  barGeometry,
  buildRows,
  buildTimeline,
  computeRollupSpans,
  dependencyBounds,
  dependencyPath,
  formatSpan,
  isOverdue,
  nameFits,
  taskBar,
} from "@features/projects/roadmapLayout";
import type {
  MonthBand,
  RoadmapRow,
  TaskBar,
  Timeline,
  ZoomLevel,
} from "@features/projects/roadmapLayout";
import { isTaskBlocked, parentKeyOf } from "@features/projects/taskRelations";
import type { SubtaskCount, TaskRelations } from "@features/projects/taskRelations";
import type { SeenPart } from "@features/projects/tileGrid";

const ZOOM_LABEL: Record<ZoomLevel, string> = { day: "Days", week: "Weeks", month: "Months" };
const BAR_HEIGHT = 30;
const MIN_BAR_WIDTH = 30;
/** From here a bar holds its own title. */
const TITLE_INSIDE = 96;
const ROLLUP_HEIGHT = 8;
const MILESTONE_SIZE = 14;
/** Leaves the today line a third of the way in, so the near future is on screen too. */
const TODAY_LEAD = 90;
/** Room "September 2026" needs, and so how far a month label may slide in its band. */
const MONTH_LABEL_WIDTH = 124;
const MIN_LABEL_WIDTH = 96;
const MAX_LABEL_WIDTH = 240;
/** Reaches over the timeline only, so it takes no press from the labels. */
const HANDLE_WIDTH = 24;
const GRIP_WIDTH = 4;
const INDENT = 8;
const GLYPH = 14;
const LABEL_GAP = 6;
/** What counts as work around today. */
const NEAR_DAYS = 14;
/** Lets the last row scroll out from under the floating controls. */
const CONTROLS_CLEARANCE = perPlatform(TOUCH) * 2 + SPACE.md;

type ProjectRoadmapViewProps = {
  tasks: SerializedTask[];
  /** Built from every loaded task, not just the visible ones. */
  relations: TaskRelations;
  projectSlug: string;
  statusOptions: PlainSelectOption[];
  priorityOptions: PlainSelectOption[];
  onOpenTask: (taskId: string) => void;
};

export function ProjectRoadmapView({
  tasks,
  relations,
  projectSlug,
  statusOptions,
  priorityOptions,
  onOpenTask,
}: ProjectRoadmapViewProps) {
  const T = useTheme();
  const [zoom, setZoom] = useState<ZoomLevel>("week");
  const [collapsed, setCollapsed] = useState<string[]>([]);
  const [viewportHeight, setViewportHeight] = useState(0);
  const bottomPad = useBottomInset();
  // The header follows the body on the UI thread rather than through a JS
  // onScroll callback, so the two cannot tear apart during a fast fling.
  const scrollX = useSharedValue(0);
  const scrollY = useSharedValue(0);
  const { width: windowWidth } = useWindowDimensions();
  const seen = useDerivedValue(() => ({
    x: scrollX.value,
    y: scrollY.value,
    width: windowWidth,
    height: viewportHeight,
    scale: 1,
  }));
  const bodyScroll = useAnimatedRef<Animated.ScrollView>();
  const onBodyScroll = useAnimatedScrollHandler((event) => {
    scrollX.value = event.contentOffset.x;
  });

  const rollup = useMemo(() => computeRollupSpans(tasks), [tasks]);
  const bars = useMemo(() => {
    const map = new Map<string, TaskBar>();
    for (const task of tasks) {
      const bar = taskBar(task, rollup);
      if (bar) map.set(task.id, bar);
    }
    return map;
  }, [tasks, rollup]);

  const scheduled = useMemo(() => tasks.filter((t) => bars.has(t.id)), [tasks, bars]);
  const unscheduled = useMemo(() => tasks.filter((t) => !bars.has(t.id)), [tasks, bars]);
  const rows = useMemo(() => buildRows(scheduled, new Set(collapsed)), [scheduled, collapsed]);

  const timeline = useMemo(() => {
    const dates = [...bars.values()].flatMap((bar) => [bar.start, bar.end]);
    return buildTimeline(dates, zoom);
  }, [bars, zoom]);

  // scrollTo has to run on the UI thread for an animated ref; the ref's own
  // `current` is the animated wrapper, not a scrollable.
  const scrollToToday = useCallback(
    (animated: boolean) => {
      const x = Math.max(0, timeline.todayX - TODAY_LEAD);
      runOnUI(() => {
        "worklet";
        scrollTo(bodyScroll, x, 0, animated);
      })();
    },
    [bodyScroll, timeline.todayX],
  );

  // Old work comes first in most projects, and none of it is near today. Without this the timeline
  // opens on empty rows.
  const rowsScroll = useRef<ScrollView>(null);
  const currentRow = useMemo(() => currentRowIndex(rows, bars), [rows, bars]);
  const scrollToCurrentRow = useCallback(
    (animated: boolean) => {
      rowsScroll.current?.scrollTo({ y: Math.max(0, currentRow - 1) * ROW_HEIGHT, animated });
    },
    [currentRow],
  );
  const placed = useRef(false);
  const onRowsLayout = (height: number) => {
    setViewportHeight(height);
    if (placed.current) return;
    placed.current = true;
    if (currentRow * ROW_HEIGHT > height / 2) scrollToCurrentRow(false);
  };

  // The window is rebuilt on every zoom change, so the offset that framed today
  // no longer means the same date - re-frame it instead of leaving the user
  // somewhere arbitrary in the new scale.
  useEffect(() => {
    const id = setTimeout(() => scrollToToday(false), 0);
    return () => clearTimeout(id);
  }, [scrollToToday]);

  const toggleCollapsed = (taskId: string) =>
    setCollapsed((prev) =>
      prev.includes(taskId) ? prev.filter((id) => id !== taskId) : [...prev, taskId],
    );

  // The split lives in a shared value, so dragging it resizes both panes on the
  // UI thread - the timeline is the flex sibling and follows for free.
  const labelWidth = useSharedValue(LABEL_WIDTH);
  const [columnWidth, setColumnWidth] = useState(LABEL_WIDTH);
  const dragStart = useSharedValue(LABEL_WIDTH);
  const resize = Gesture.Pan()
    .activeOffsetX([-6, 6])
    .failOffsetY([-12, 12])
    .onStart(() => {
      dragStart.value = labelWidth.value;
    })
    .onChange((event) => {
      labelWidth.value = Math.min(
        Math.max(dragStart.value + event.translationX, MIN_LABEL_WIDTH),
        MAX_LABEL_WIDTH,
      );
    })
    .onEnd(() => runOnJS(setColumnWidth)(labelWidth.value));
  const paneStyle = useAnimatedStyle(() => ({ width: labelWidth.value }));
  const handleStyle = useAnimatedStyle(() => ({ left: labelWidth.value - GRIP_WIDTH / 2 }));

  const zoomMenu = usePopoverMenu([
    {
      title: "Scale",
      items: ZOOM_LEVELS.map((level) => ({
        key: level,
        label: ZOOM_LABEL[level],
        selected: level === zoom,
        onPress: () => setZoom(level),
      })),
    },
  ]);

  if (tasks.length === 0) {
    return (
      <EmptyState
        icon={CalendarBlank}
        title="Nothing to plan"
        text="Tasks show up here as soon as there are some in this view."
      />
    );
  }

  // The grid runs to the edge of the screen. A timeline that stops above it reads as broken.
  const rowsHeight = rows.length * ROW_HEIGHT;
  const gridHeight =
    unscheduled.length > 0 ? rowsHeight : Math.max(rowsHeight + bottomPad, viewportHeight);

  return (
    <View style={styles.fill}>
      <View style={[styles.headerRow, { borderBottomColor: T.border }]}>
        <Animated.View style={[styles.headerCorner, { borderRightColor: T.border }, paneStyle]}>
          <AppText variant="caption" tone="secondary" numberOfLines={1}>
            {rows.length} task{rows.length === 1 ? "" : "s"}
          </AppText>
        </Animated.View>
        <View style={styles.headerClip}>
          <TimelineHeader timeline={timeline} scrollX={scrollX} />
        </View>
      </View>

      <ScrollView
        ref={rowsScroll}
        contentInsetAdjustmentBehavior="never"
        showsVerticalScrollIndicator={false}
        scrollEventThrottle={16}
        onScroll={(event) => {
          scrollY.value = event.nativeEvent.contentOffset.y;
        }}
        onLayout={(event) => onRowsLayout(event.nativeEvent.layout.height)}
        contentContainerStyle={
          unscheduled.length > 0 ? { paddingBottom: bottomPad + CONTROLS_CLEARANCE } : undefined
        }
      >
        <View style={styles.gantt}>
          <Animated.View style={[styles.labels, { borderRightColor: T.border }, paneStyle]}>
            {rows.map((row) => (
              <RoadmapLabel
                key={row.task.id}
                row={row}
                status={getOptionById(statusOptions, row.task.status)}
                blocked={isTaskBlocked(row.task, relations.byId)}
                parentKey={
                  // A root with a parent is a subtask whose parent is filtered out.
                  row.depth === 0 ? parentKeyOf(row.task, relations.byId, projectSlug) : null
                }
                bar={bars.get(row.task.id)}
                collapsed={collapsed.includes(row.task.id)}
                onToggle={() => toggleCollapsed(row.task.id)}
                onPress={() => onOpenTask(row.task.id)}
              />
            ))}
          </Animated.View>

          <Animated.ScrollView
            ref={bodyScroll}
            horizontal
            contentInsetAdjustmentBehavior="never"
            showsHorizontalScrollIndicator={false}
            scrollEventThrottle={16}
            onScroll={onBodyScroll}
          >
            <View style={{ width: timeline.width, height: gridHeight }}>
              <TimelineGrid timeline={timeline} rowCount={rows.length} height={gridHeight} />
              <DependencyLayer
                rows={rows}
                bars={bars}
                timeline={timeline}
                zoom={zoom}
                color={T.textDim}
                seen={seen}
              />

              {rows.map((row, index) => (
                <Touch
                  key={row.task.id}
                  feedback="none"
                  style={[styles.barRow, { top: index * ROW_HEIGHT }]}
                  onPress={() => onOpenTask(row.task.id)}
                  // The label of the row says and does the same.
                  accessible={false}
                  importantForAccessibility="no-hide-descendants"
                >
                  <RoadmapBar
                    named={nameFits(row.task.title, nameWidth(row, columnWidth))}
                    bar={bars.get(row.task.id)!}
                    task={row.task}
                    subtasks={relations.subtaskCounts.get(row.task.id)}
                    timeline={timeline}
                    zoom={zoom}
                    color={getOptionById(statusOptions, row.task.status)?.color}
                  />
                </Touch>
              ))}

              {timeline.todayX >= 0 && timeline.todayX <= timeline.width && (
                <View
                  pointerEvents="none"
                  style={[
                    styles.todayLine,
                    { left: timeline.todayX, backgroundColor: T.accentText },
                  ]}
                />
              )}
            </View>
          </Animated.ScrollView>
        </View>

        {unscheduled.length > 0 && (
          <UnscheduledSection
            tasks={unscheduled}
            relations={relations}
            projectSlug={projectSlug}
            statusOptions={statusOptions}
            priorityOptions={priorityOptions}
            onOpenTask={onOpenTask}
          />
        )}
      </ScrollView>

      {/* Sits over the seam rather than inside either pane: the label column
        scrolls with the rows and the timeline scrolls sideways, so neither
        could hold a grip that stays on the divider. */}
      <GestureDetector gesture={resize}>
        <Animated.View style={[styles.resizeHandle, handleStyle]}>
          <View style={[styles.resizeGrip, { backgroundColor: T.outline }]} />
        </Animated.View>
      </GestureDetector>

      <FloatingControls>
        <IconButton
          icon={CalendarCheck}
          label="Go to today"
          onPress={() => {
            scrollToToday(true);
            scrollToCurrentRow(true);
          }}
        />
        <IconButton
          ref={zoomMenu.anchorRef}
          icon={ArrowsOutLineHorizontal}
          label={`Scale, ${ZOOM_LABEL[zoom]}`}
          onPress={zoomMenu.open}
        />
      </FloatingControls>
      {zoomMenu.menu}
    </View>
  );
}

/** What the glyph, the caret and the margins of a row leave for its name. */
function nameWidth({ depth, hasChildren }: RoadmapRow, columnWidth: number): number {
  const icons = hasChildren ? 2 : 1;
  return columnWidth - SPACE.md - depth * INDENT - SPACE.sm - icons * (GLYPH + LABEL_GAP);
}

/** The first row with open work around today, or the first row of all. */
function currentRowIndex(rows: RoadmapRow[], bars: Map<string, TaskBar>): number {
  const today = startOfToday();
  const soon = addDays(today, NEAR_DAYS);
  const index = rows.findIndex(({ task }) => {
    const bar = bars.get(task.id);
    return !!bar && !task.completedAt && bar.end >= today && bar.start <= soon;
  });
  return Math.max(0, index);
}

function DependencyLayer({
  rows,
  bars,
  timeline,
  zoom,
  color,
  seen,
}: {
  rows: RoadmapRow[];
  bars: Map<string, TaskBar>;
  timeline: Timeline;
  zoom: ZoomLevel;
  color: string;
  seen: DerivedValue<SeenPart>;
}) {
  const links = useMemo(() => {
    const rowIndex = new Map(rows.map((row, index) => [row.task.id, index]));
    const out: CanvasShape[] = [];

    for (const row of rows) {
      const to = bars.get(row.task.id);
      const toIndex = rowIndex.get(row.task.id);
      if (!to || toIndex === undefined) continue;

      for (const blockerId of row.task.blockedByTaskIds) {
        const from = bars.get(blockerId);
        const fromIndex = rowIndex.get(blockerId);
        // A blocker that is filtered out, collapsed away, or unscheduled has no
        // anchor to draw from - the dependency still exists, it just has no line.
        if (!from || fromIndex === undefined) continue;

        const fromGeo = barGeometry(from, timeline.start, zoom);
        const toGeo = barGeometry(to, timeline.start, zoom);
        const sx = fromGeo.left + fromGeo.width;
        const sy = fromIndex * ROW_HEIGHT + ROW_HEIGHT / 2;
        const ex = toGeo.left - 5;
        const ey = toIndex * ROW_HEIGHT + ROW_HEIGHT / 2;
        out.push({
          bounds: dependencyBounds(sx, sy, ex, ey),
          element: (
            <React.Fragment key={`${blockerId}-${row.task.id}`}>
              <Path
                d={dependencyPath(sx, sy, ex, ey)}
                stroke={color}
                strokeWidth={1.5}
                strokeDasharray="5 4"
                fill="none"
                opacity={0.85}
              />
              <Polygon
                points={`${ex},${ey - 3.5} ${ex + 5},${ey} ${ex},${ey + 3.5}`}
                fill={color}
                opacity={0.85}
              />
            </React.Fragment>
          ),
        });
      }
    }
    return out;
  }, [rows, bars, timeline, zoom, color]);

  return links.length > 0 ? <SvgTiles shapes={links} seen={seen} /> : null;
}

function TimelineHeader({
  timeline,
  scrollX,
}: {
  timeline: Timeline;
  scrollX: SharedValue<number>;
}) {
  const T = useTheme();
  const trackStyle = useAnimatedStyle(() => ({ transform: [{ translateX: -scrollX.value }] }));

  return (
    <Animated.View style={[{ width: timeline.width, height: HEADER_HEIGHT }, trackStyle]}>
      <View style={styles.monthBand}>
        {timeline.months.map((month) => (
          <MonthCell key={month.key} month={month} scrollX={scrollX} />
        ))}
      </View>

      <View style={styles.periodBand}>
        {timeline.columns.map((column) => (
          <View
            key={column.key}
            style={[styles.periodCell, { left: column.left, width: column.width }]}
          >
            <View style={[styles.period, column.isToday && { backgroundColor: T.accent }]}>
              <AppText
                variant="caption"
                numberOfLines={1}
                maxFontSizeMultiplier={1}
                style={{ color: column.isToday ? T.onAccent : T.textDim }}
              >
                {column.label}
              </AppText>
            </View>
          </View>
        ))}
      </View>
    </Animated.View>
  );
}

/**
 * The month name slides along inside its own band while that band is the one on
 * screen, so a wide month scrolled halfway past still says which month it is.
 */
function MonthCell({ month, scrollX }: { month: MonthBand; scrollX: SharedValue<number> }) {
  const T = useTheme();
  const labelStyle = useAnimatedStyle(() => {
    const slack = Math.max(0, month.width - MONTH_LABEL_WIDTH);
    const offset = Math.min(Math.max(scrollX.value - month.left, 0), slack);
    return { transform: [{ translateX: offset }] };
  });

  return (
    <View
      style={[
        styles.monthCell,
        { left: month.left, width: month.width, borderLeftColor: T.border },
      ]}
    >
      <Animated.Text
        style={[styles.monthText, { color: T.text }, labelStyle]}
        numberOfLines={1}
        maxFontSizeMultiplier={1}
      >
        {month.label}
      </Animated.Text>
    </View>
  );
}

function TimelineGrid({
  timeline,
  rowCount,
  height,
}: {
  timeline: Timeline;
  rowCount: number;
  height: number;
}) {
  const T = useTheme();
  return (
    <View pointerEvents="none" style={StyleSheet.absoluteFill}>
      {timeline.columns.map((column) => (
        <View
          key={column.key}
          style={[
            styles.gridColumn,
            { left: column.left, width: column.width, height },
            column.isWeekend && { backgroundColor: withAlpha(T.surface, 0.6) },
            { borderLeftColor: withAlpha(T.border, column.startsMonth ? 1 : 0.5) },
          ]}
        />
      ))}
      {Array.from({ length: rowCount }, (_, i) => (
        <View
          key={`r${i}`}
          style={[
            styles.gridRow,
            { top: (i + 1) * ROW_HEIGHT - 1, borderBottomColor: withAlpha(T.border, 0.5) },
          ]}
        />
      ))}
    </View>
  );
}

function RoadmapLabel({
  row,
  status,
  blocked,
  parentKey,
  bar,
  collapsed,
  onToggle,
  onPress,
}: {
  row: RoadmapRow;
  status: PlainSelectOption | undefined;
  blocked: boolean;
  parentKey: string | null;
  bar: TaskBar | undefined;
  collapsed: boolean;
  onToggle: () => void;
  onPress: () => void;
}) {
  const T = useTheme();
  const { task, depth, hasChildren } = row;
  const range = bar ? formatSpan(bar.start, bar.end) : "";
  const overdue = isOverdue(task);
  const Caret = collapsed ? CaretRight : CaretDown;

  return (
    <Touch
      feedback="highlight"
      style={[
        styles.labelCell,
        { borderBottomColor: withAlpha(T.border, 0.5), paddingLeft: SPACE.md + depth * INDENT },
      ]}
      onPress={onPress}
      accessibilityLabel={[
        task.title,
        status?.label,
        overdue ? `overdue, ${range}` : range,
        blocked ? "blocked" : null,
        parentKey ? `subtask of ${parentKey}` : null,
      ]
        .filter(Boolean)
        .join(", ")}
    >
      <StatusGlyph status={status} size={GLYPH} />
      <AppText
        variant="footnote"
        weight="medium"
        tone={task.completedAt ? "secondary" : "primary"}
        numberOfLines={2}
        maxFontSizeMultiplier={1.2}
        style={styles.labelText}
      >
        {task.title}
      </AppText>
      {blocked ? <Prohibit size={GLYPH} color={T.orange} /> : null}
      {hasChildren ? (
        <Caret key={collapsed ? "right" : "down"} size={GLYPH} color={T.textDim} />
      ) : null}
      {hasChildren ? (
        <Touch
          borderless
          onPress={onToggle}
          style={styles.fold}
          accessibilityRole="button"
          accessibilityState={{ expanded: !collapsed }}
          accessibilityLabel={`${collapsed ? "Show" : "Hide"} subtasks of ${task.title}`}
        />
      ) : null}
    </Touch>
  );
}

function RoadmapBar({
  named,
  bar,
  task,
  subtasks,
  timeline,
  zoom,
  color,
}: {
  /** The column at the left shows the whole name, so a short bar does not repeat it. */
  named: boolean;
  bar: TaskBar;
  task: SerializedTask;
  subtasks: SubtaskCount | undefined;
  timeline: Timeline;
  zoom: ZoomLevel;
  color: string | undefined;
}) {
  const T = useTheme();
  const geo = barGeometry(bar, timeline.start, zoom);
  const done = !!task.completedAt;
  const tint = done ? { fg: T.textDim, bg: T.surface } : readableTint(color, T);
  const titleColor = done ? T.textDim : T.text;

  if (bar.kind === "milestone") {
    return (
      <View style={[styles.milestoneWrap, { left: geo.left - MILESTONE_SIZE / 2 }]}>
        <View style={[styles.milestone, { backgroundColor: tint.fg }]} />
        {named ? null : (
          <AppText
            variant="caption"
            numberOfLines={1}
            maxFontSizeMultiplier={1.2}
            style={[styles.sideTitle, { color: titleColor }]}
          >
            {task.title}
          </AppText>
        )}
      </View>
    );
  }

  if (bar.kind === "rollup") {
    // A summary bracket, not a bar: the parent owns no dates, it only spans
    // whatever its children ended up occupying.
    return (
      <View style={[styles.rollup, { left: geo.left, width: geo.width }]}>
        <View style={[styles.rollupBody, { backgroundColor: withAlpha(tint.fg, 0.5) }]} />
        <View style={[styles.rollupCap, { backgroundColor: tint.fg, left: 0 }]} />
        <View style={[styles.rollupCap, { backgroundColor: tint.fg, right: 0 }]} />
      </View>
    );
  }

  const overdue = isOverdue(task);
  const progress = subtasks ? Math.round((subtasks.done / subtasks.total) * 100) : 0;
  // An open-ended task is anchored on the date it does have, so the missing end
  // reads as missing rather than as a one-day task.
  const width = Math.max(geo.width, MIN_BAR_WIDTH);
  const left = bar.kind === "due" ? geo.left + geo.width - width : geo.left;
  const insideTitle = width >= TITLE_INSIDE;
  const title = (
    <AppText
      variant="caption"
      numberOfLines={1}
      maxFontSizeMultiplier={1.2}
      style={[
        insideTitle
          ? styles.barTitle
          : [styles.sideTitle, styles.besideBar, { left: left + width }],
        { color: titleColor },
      ]}
    >
      {task.title}
    </AppText>
  );

  return (
    <>
      <View
        style={[
          styles.bar,
          { left, width, backgroundColor: tint.bg, borderColor: overdue ? T.red : tint.bg },
        ]}
      >
        {progress > 0 && !done && (
          <View
            pointerEvents="none"
            style={[
              styles.barProgress,
              { width: `${progress}%`, backgroundColor: withAlpha(tint.fg, 0.24) },
            ]}
          />
        )}
        {overdue && <Flag size={14} color={T.red} weight="fill" />}
        {insideTitle && title}
      </View>
      {insideTitle || named ? null : title}
    </>
  );
}

function UnscheduledSection({
  tasks,
  relations,
  projectSlug,
  statusOptions,
  priorityOptions,
  onOpenTask,
}: {
  tasks: SerializedTask[];
  relations: TaskRelations;
  projectSlug: string;
  statusOptions: PlainSelectOption[];
  priorityOptions: PlainSelectOption[];
  onOpenTask: (taskId: string) => void;
}) {
  const T = useTheme();
  const [open, setOpen] = useState(false);

  return (
    <View style={[styles.unscheduled, { borderTopColor: T.border }]}>
      <SectionHeader
        title="Without dates"
        count={tasks.length}
        collapsed={!open}
        onToggle={() => setOpen((prev) => !prev)}
      />
      {open
        ? tasks.map((task) => (
            <BacklogTaskRow
              key={task.id}
              task={task}
              relations={relations}
              projectSlug={projectSlug}
              statusOptions={statusOptions}
              priorityOptions={priorityOptions}
              showParent
              onPress={onOpenTask}
            />
          ))
        : null}
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  headerRow: { flexDirection: "row", borderBottomWidth: StyleSheet.hairlineWidth },
  headerClip: { flex: 1, overflow: "hidden" },
  headerCorner: {
    height: HEADER_HEIGHT,
    justifyContent: "flex-end",
    paddingBottom: SPACE.sm,
    paddingLeft: SPACE.md,
    borderRightWidth: StyleSheet.hairlineWidth,
  },
  resizeHandle: {
    position: "absolute",
    top: 0,
    bottom: 0,
    width: HANDLE_WIDTH,
    justifyContent: "center",
  },
  resizeGrip: { width: GRIP_WIDTH, height: 36, borderRadius: 2 },
  monthBand: { height: MONTH_BAND_HEIGHT },
  monthCell: {
    position: "absolute",
    top: 0,
    height: MONTH_BAND_HEIGHT,
    justifyContent: "center",
    paddingLeft: SPACE.sm,
    borderLeftWidth: StyleSheet.hairlineWidth,
  },
  monthText: { ...TYPE.footnote, fontWeight: FONT.semibold },
  periodBand: { height: PERIOD_BAND_HEIGHT },
  periodCell: {
    position: "absolute",
    top: 0,
    height: PERIOD_BAND_HEIGHT,
    alignItems: "center",
    justifyContent: "center",
  },
  period: {
    minWidth: 24,
    height: 22,
    paddingHorizontal: 6,
    borderRadius: 11,
    alignItems: "center",
    justifyContent: "center",
  },
  gantt: { flexDirection: "row" },
  labels: { borderRightWidth: StyleSheet.hairlineWidth },
  labelCell: {
    height: ROW_HEIGHT,
    flexDirection: "row",
    alignItems: "center",
    gap: LABEL_GAP,
    paddingRight: SPACE.sm,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  labelText: { flex: 1, minWidth: 0 },
  // Lies over the caret, which is too small to hit and leaves the title its full width.
  fold: {
    position: "absolute",
    right: 0,
    top: 0,
    bottom: 0,
    width: perPlatform(TOUCH),
  },
  gridColumn: { position: "absolute", top: 0, borderLeftWidth: StyleSheet.hairlineWidth },
  gridRow: { position: "absolute", left: 0, right: 0, borderBottomWidth: StyleSheet.hairlineWidth },
  barRow: { position: "absolute", left: 0, right: 0, height: ROW_HEIGHT, justifyContent: "center" },
  bar: {
    position: "absolute",
    height: BAR_HEIGHT,
    borderRadius: 8,
    borderWidth: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: SPACE.xs,
    paddingHorizontal: 7,
    overflow: "hidden",
  },
  barProgress: { position: "absolute", left: 0, top: 0, bottom: 0 },
  barTitle: { flex: 1 },
  besideBar: { position: "absolute", marginLeft: 6 },
  sideTitle: { maxWidth: 160 },
  rollup: { position: "absolute", height: ROLLUP_HEIGHT, justifyContent: "center" },
  rollupBody: { height: 4, borderRadius: 2 },
  rollupCap: { position: "absolute", width: 3, height: ROLLUP_HEIGHT, borderRadius: 1 },
  milestoneWrap: { position: "absolute", flexDirection: "row", alignItems: "center", gap: 6 },
  milestone: {
    width: MILESTONE_SIZE,
    height: MILESTONE_SIZE,
    borderRadius: 2,
    transform: [{ rotate: "45deg" }],
  },
  todayLine: { position: "absolute", top: 0, bottom: 0, width: 2 },
  unscheduled: { borderTopWidth: StyleSheet.hairlineWidth },
});
