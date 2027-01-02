import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { StyleSheet, View } from "react-native";
import { Path, Polygon } from "react-native-svg";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import Animated, {
  runOnJS,
  useAnimatedStyle,
  useDerivedValue,
  useSharedValue,
  withTiming,
} from "react-native-reanimated";
import {
  CornersOut,
  Graph,
  Info,
  Lightning,
  Minus,
  Plus,
  TreeStructure,
} from "phosphor-react-native";
import { AppText } from "@shared/components/AppText";
import { BottomSheet } from "@shared/components/BottomSheet";
import { EmptyState } from "@shared/components/EmptyState";
import { FloatingControls } from "@shared/components/FloatingControls";
import { IconButton } from "@shared/components/IconButton";
import { ListGroup } from "@shared/components/ListGroup";
import { LoadingState } from "@shared/components/LoadingState";
import { SheetHeader } from "@shared/components/SheetHeader";
import { SheetScroll } from "@shared/components/SheetScroll";
import { ToggleRow } from "@shared/components/ToggleRow";
import { useTheme } from "@shared/hooks/useTheme";
import { useBottomInset } from "@shared/navigation/barInsets";
import { withAlpha } from "@theme/colorUtils";
import { GUTTER, SPACE } from "@theme/tokens";
import { GraphTaskNode, NODE_STATES } from "@features/projects/components/GraphTaskNode";
import { SvgTiles } from "@features/projects/components/SvgTiles";
import type { CanvasShape } from "@features/projects/components/SvgTiles";
import { StatusPill } from "@shared/components/StatusPill";
import { NODE_H, NODE_W, buildGraphLayout, edgeGeometry } from "@features/projects/graphLayout";
import type { EdgeGeometry, LayoutEdge, LayoutNode } from "@features/projects/graphLayout";
import { getOptionById } from "@features/projects/projectsSerializer";
import type {
  PlainSelectOption,
  SerializedProject,
  SerializedTask,
} from "@features/projects/projectsSerializer";
import type { TaskRelations } from "@features/projects/taskRelations";
import { useProjectSprints } from "@features/projects/useProjects";

const MIN_ZOOM = 0.15;
const MAX_ZOOM = 2.5;
const SETTLE_MS = 200;
const DIAMOND = 5;

interface ViewTransform {
  scale: number;
  x: number;
  y: number;
}

type ProjectGraphViewProps = {
  project: SerializedProject;
  /**
   * Subtasks included: a dependency graph that hides children hides their
   * blockers too.
   */
  tasks: SerializedTask[];
  /** Built from every loaded task, not just the visible ones. */
  relations: TaskRelations;
  statusOptions: PlainSelectOption[];
  priorityOptions: PlainSelectOption[];
  onOpenTask: (taskId: string) => void;
};

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

export function ProjectGraphView({
  project,
  tasks,
  relations,
  statusOptions,
  priorityOptions,
  onOpenTask,
}: ProjectGraphViewProps) {
  const T = useTheme();
  const sprintsQuery = useProjectSprints(project.id);

  const sprints = useMemo(
    () => (sprintsQuery.data ?? []).filter((s) => s.status !== "closed"),
    [sprintsQuery.data],
  );

  const [showCriticalPath, setShowCriticalPath] = useState(false);
  // Parent/child links on by default; toggle off when the graph gets dense.
  const [showHierarchy, setShowHierarchy] = useState(true);
  const [optionsOpen, setOptionsOpen] = useState(false);
  const [viewport, setViewport] = useState({ width: 0, height: 0 });
  const openHeight = viewport.height - useBottomInset(0);
  const [userView, setUserView] = useState<ViewTransform | null>(null);

  const layout = useMemo(
    () => buildGraphLayout(tasks, sprints, relations.byId),
    [tasks, sprints, relations.byId],
  );

  /**
   * Where the graph starts: at the first tasks, in the size the text of a node is made for. A graph
   * of 200 tasks that fits the screen is a pattern and not a text.
   */
  const startView = useMemo<ViewTransform>(() => {
    const margin = layout ? (viewport.width - layout.canvasWidth) / 2 : 0;
    return { scale: 1, x: Math.max(0, margin), y: 0 };
  }, [layout, viewport.width]);

  // Until the finger touches it the graph keeps its start, so a task added on
  // another device does not leave the view pointing at empty canvas.
  const view = userView ?? startView;

  const scale = useSharedValue(1);
  const tx = useSharedValue(0);
  const ty = useSharedValue(0);

  // Pan and pinch run simultaneously, and either one re-rendering the screen
  // would let the effect below animate the transform back to the last committed
  // one mid-gesture. Counted rather than flagged: lifting one finger of a pinch
  // ends that gesture while the pan keeps running, and a boolean would hand the
  // transform back to the effect with a finger still down.
  const activeGestures = useRef(0);
  const beginGesture = useCallback(() => {
    activeGestures.current += 1;
  }, []);
  const endGesture = useCallback(() => {
    activeGestures.current = Math.max(0, activeGestures.current - 1);
  }, []);

  useEffect(() => {
    if (activeGestures.current > 0) return;
    scale.value = withTiming(view.scale, { duration: SETTLE_MS });
    tx.value = withTiming(view.x, { duration: SETTLE_MS });
    ty.value = withTiming(view.y, { duration: SETTLE_MS });
  }, [view, scale, tx, ty]);

  // The gesture count is decremented by onFinalize, which always runs after
  // onEnd - committing must not clear it, or the surviving gesture is dropped.
  const commit = useCallback(
    (next: ViewTransform) => {
      setUserView(next);
    },
    [setUserView],
  );

  // Both gestures ADD to the transform rather than each writing it from its own
  // snapshot. Pinch and pan are simultaneous, so absolute writes would have the
  // two of them overwriting each other every frame, which reads as flicker.
  //
  // Rebuilt every render on purpose: nothing re-renders while a finger is down,
  // so the detector is never swapped mid-gesture, and memoizing would mean
  // listing shared values as hook deps.
  const pan = Gesture.Pan()
    .minDistance(4)
    .averageTouches(true)
    .onStart(() => {
      runOnJS(beginGesture)();
    })
    .onChange((event) => {
      tx.value += event.changeX;
      ty.value += event.changeY;
    })
    .onEnd(() => {
      runOnJS(commit)({ scale: scale.value, x: tx.value, y: ty.value });
    })
    // Also runs when the gesture is interrupted, so an aborted pan can never
    // leave the transform locked away from the effect above.
    .onFinalize(() => {
      runOnJS(endGesture)();
    });

  const pinch = Gesture.Pinch()
    .onStart(() => {
      runOnJS(beginGesture)();
    })
    .onChange((event) => {
      const next = Math.min(Math.max(scale.value * event.scaleChange, MIN_ZOOM), MAX_ZOOM);
      // Hold the point under the fingers still: a canvas point sits at
      // `t + c * s`, so keeping it put means t' = focal - (focal - t) * s'/s.
      const factor = next / scale.value;
      tx.value = event.focalX - (event.focalX - tx.value) * factor;
      ty.value = event.focalY - (event.focalY - ty.value) * factor;
      scale.value = next;
    })
    .onEnd(() => {
      runOnJS(commit)({ scale: scale.value, x: tx.value, y: ty.value });
    })
    // Also runs when the gesture is interrupted, so an aborted pinch can never
    // leave the transform locked away from the effect above.
    .onFinalize(() => {
      runOnJS(endGesture)();
    });

  const canvasStyle = useAnimatedStyle(() => ({
    transform: [{ translateX: tx.value }, { translateY: ty.value }, { scale: scale.value }],
  }));

  const seen = useDerivedValue(() => ({
    x: -tx.value / scale.value,
    y: -ty.value / scale.value,
    width: viewport.width / scale.value,
    height: viewport.height / scale.value,
    scale: scale.value,
  }));

  const lines = useMemo<CanvasShape[]>(() => {
    if (!layout) return [];
    const nodeById = new Map(layout.nodes.map((node) => [node.id, node]));
    const between = (
      edges: readonly LayoutEdge[],
      draw: (edge: LayoutEdge, from: LayoutNode, geometry: EdgeGeometry) => React.ReactElement,
    ) =>
      edges.flatMap((edge) => {
        const from = nodeById.get(edge.fromId);
        const to = nodeById.get(edge.toId);
        if (!from || !to) return [];
        const geometry = edgeGeometry(from, to);
        return [{ bounds: geometry.bounds, element: draw(edge, from, geometry) }];
      });

    const hierarchy = between(
      showHierarchy ? layout.containmentEdges : [],
      (edge, from, { path }) => {
        const cx = from.x + NODE_W;
        const cy = from.y + NODE_H / 2;
        return (
          <React.Fragment key={`contain-${edge.fromId}-${edge.toId}`}>
            <Path
              d={path}
              fill="none"
              stroke={T.textDim}
              strokeWidth={1.25}
              strokeDasharray="2 5"
              opacity={0.55}
            />
            <Polygon
              points={`${cx},${cy - DIAMOND} ${cx + DIAMOND},${cy} ${cx},${cy + DIAMOND} ${cx - DIAMOND},${cy}`}
              fill={T.textDim}
              opacity={0.6}
            />
          </React.Fragment>
        );
      },
    );
    const dependencies = between(layout.edges, (edge, _from, { path, arrow }) => {
      const critical =
        showCriticalPath && layout.criticalPath.pathEdges.has(`${edge.fromId}->${edge.toId}`);
      const color = critical ? T.accentText : edge.satisfied ? T.green : T.red;
      const opacity = critical ? 1 : edge.satisfied ? 0.5 : 0.8;
      return (
        <React.Fragment key={`${edge.fromId}-${edge.toId}`}>
          <Path
            d={path}
            fill="none"
            stroke={color}
            strokeWidth={critical ? 3 : 1.5}
            strokeDasharray={!critical && edge.satisfied ? "5 3" : undefined}
            opacity={opacity}
          />
          <Polygon points={arrow} fill={color} opacity={opacity} />
        </React.Fragment>
      );
    });
    return [...hierarchy, ...dependencies];
  }, [layout, showCriticalPath, showHierarchy, T]);

  const showAll = () => {
    if (!layout) return;
    const fit = Math.min(viewport.width / layout.canvasWidth, openHeight / layout.canvasHeight, 1);
    const next = Math.max(fit, MIN_ZOOM);
    setUserView({
      scale: next,
      x: (viewport.width - layout.canvasWidth * next) / 2,
      y: Math.max(0, (openHeight - layout.canvasHeight * next) / 2),
    });
  };

  const zoomBy = (factor: number) => {
    const next = clamp(view.scale * factor, MIN_ZOOM, MAX_ZOOM);
    const cx = viewport.width / 2;
    const cy = openHeight / 2;
    const canvasX = (cx - view.x) / view.scale;
    const canvasY = (cy - view.y) / view.scale;
    setUserView({ scale: next, x: cx - canvasX * next, y: cy - canvasY * next });
  };

  if (sprintsQuery.isPending) return <LoadingState leading="none" />;

  if (!layout) {
    return (
      <EmptyState
        icon={Graph}
        title="Nothing to connect"
        text="Tasks and what blocks them show up here as soon as there are some in this view."
      />
    );
  }

  const { criticalPath } = layout;

  return (
    <View
      style={styles.fill}
      onLayout={(event) =>
        setViewport({
          width: event.nativeEvent.layout.width,
          height: event.nativeEvent.layout.height,
        })
      }
    >
      <GestureDetector gesture={Gesture.Simultaneous(pan, pinch)}>
        <Animated.View style={styles.clip}>
          <Animated.View
            style={[
              styles.canvas,
              { width: layout.canvasWidth, height: layout.canvasHeight },
              canvasStyle,
            ]}
          >
            {layout.groups.map((group) => {
              const active = group.status === "active";
              return (
                <View
                  key={group.sprintId ?? "__backlog__"}
                  style={[
                    styles.group,
                    {
                      left: group.bounds.x,
                      top: group.bounds.y,
                      width: group.bounds.width,
                      height: group.bounds.height,
                      borderColor: active ? T.accentText : T.border,
                      backgroundColor: withAlpha(T.surface, 0.5),
                    },
                  ]}
                >
                  <AppText
                    variant="subhead"
                    weight="semibold"
                    tone={active ? "accent" : "secondary"}
                    numberOfLines={1}
                    maxFontSizeMultiplier={1}
                  >
                    {group.label}
                  </AppText>
                </View>
              );
            })}

            <SvgTiles shapes={lines} seen={seen} />

            {layout.nodes.map((node) => (
              <GraphTaskNode
                key={node.id}
                node={node}
                projectSlug={project.slug}
                status={getOptionById(statusOptions, node.statusId)}
                priority={getOptionById(priorityOptions, node.priority)}
                onCriticalPath={showCriticalPath && criticalPath.pathNodeIds.has(node.id)}
                downstreamCount={criticalPath.downstreamCounts.get(node.id) ?? 0}
                onPress={onOpenTask}
              />
            ))}
          </Animated.View>
        </Animated.View>
      </GestureDetector>

      <FloatingControls>
        <IconButton
          icon={Info}
          label="Links and colors"
          active={showCriticalPath}
          onPress={() => setOptionsOpen(true)}
        />
        <IconButton icon={Plus} label="Zoom in" onPress={() => zoomBy(1.25)} />
        <IconButton icon={Minus} label="Zoom out" onPress={() => zoomBy(0.8)} />
        <IconButton icon={CornersOut} label="Show all" onPress={showAll} />
      </FloatingControls>

      <BottomSheet visible={optionsOpen} onClose={() => setOptionsOpen(false)}>
        <SheetHeader title="Graph" />
        <SheetScroll contentContainerStyle={styles.options}>
          <ListGroup>
            {layout.containmentEdges.length > 0 ? (
              <ToggleRow
                icon={TreeStructure}
                label="Subtasks"
                sub="Dotted lines from a task to its subtasks"
                value={showHierarchy}
                onValueChange={setShowHierarchy}
              />
            ) : null}
            <ToggleRow
              icon={Lightning}
              label="Critical path"
              sub={
                criticalPath.pathLength > 0
                  ? `The longest chain of open tasks, ${criticalPath.pathLength} long`
                  : "No open task waits for another one"
              }
              value={showCriticalPath}
              onValueChange={setShowCriticalPath}
            />
          </ListGroup>
          <View style={styles.legend}>
            {NODE_STATES.map(({ state, label, tone, meaning }) => (
              <View key={state} style={styles.legendRow}>
                <View style={styles.legendPill}>
                  <StatusPill label={label} tone={tone} />
                </View>
                <AppText variant="subhead" tone="secondary" style={styles.legendText}>
                  {meaning}
                </AppText>
              </View>
            ))}
          </View>
        </SheetScroll>
      </BottomSheet>
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1, overflow: "hidden" },
  clip: { flex: 1, overflow: "hidden" },
  canvas: { position: "absolute", left: 0, top: 0, transformOrigin: "0% 0%" },
  group: {
    position: "absolute",
    borderRadius: 20,
    borderWidth: 1,
    paddingHorizontal: 14,
    paddingTop: 12,
  },
  options: { gap: SPACE.xl, paddingTop: SPACE.xs, paddingBottom: SPACE.sm },
  legend: { gap: SPACE.md, paddingHorizontal: GUTTER },
  legendRow: { flexDirection: "row", alignItems: "center", gap: SPACE.md },
  legendPill: { width: 84 },
  legendText: { flex: 1 },
});
