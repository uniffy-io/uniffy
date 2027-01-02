import React, { useCallback, useContext, useEffect, useRef, useState } from "react";
import { StyleSheet, View } from "react-native";
import { Stack, router } from "expo-router";
import { HeaderHeightContext } from "expo-router/react-navigation";
import { CornersOut, Graph, Minus, Plus, X } from "phosphor-react-native";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import Animated, {
  SlideInDown,
  SlideOutDown,
  runOnJS,
  useAnimatedProps,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from "react-native-reanimated";
import Svg, { G } from "react-native-svg";
import { AppText } from "@shared/components/AppText";
import { Button } from "@shared/components/Button";
import { EmptyState } from "@shared/components/EmptyState";
import { FloatingControls } from "@shared/components/FloatingControls";
import { IconButton } from "@shared/components/IconButton";
import { Screen } from "@shared/components/Screen";
import { ScreenHeader } from "@shared/components/ScreenHeader";
import { ScreenScroll } from "@shared/components/ScreenScroll";
import { SurfaceLevelContext } from "@shared/components/surfaceLevel";
import { useTheme } from "@shared/hooks/useTheme";
import { readState } from "@shared/lib/failedRead";
import { useBottomInset } from "@shared/navigation/barInsets";
import { NoteGraphDrawing } from "@features/notes/components/NoteGraphDrawing";
import { clampZoom, fitView, simulationTick } from "@features/notes/noteGraphLayout";
import type { LinkPair } from "@features/notes/noteGraphLayout";
import { useNotesGraph } from "@features/notes/useNotesGraph";
import type { NotesGraphData, SimNode } from "@features/notes/useNotesGraph";
import { isIOS } from "@theme/platform";
import { floatingShadow } from "@theme/shadow";
import { DURATION, GUTTER, RADIUS, SPACE } from "@theme/tokens";

const AnimatedG = Animated.createAnimatedComponent(G);

const HIT_RADIUS = 24;
const MAX_TICKS = 130;
const TICKS_PER_FRAME = 3;
const ZOOM_STEP = 1.4;
// Room for the names and for the controls at the side, while everything is in view.
const FIT_MARGIN = { side: 72, end: 32 };

export function NotesGraphScreen() {
  const graph = useNotesGraph();
  const data = graph.data;
  const count = data?.nodes.length ?? 0;
  const links = data?.links.filter((link) => link.source !== link.target).length ?? 0;
  const subtitle = data
    ? `${count} ${data.truncated ? "most recent notes" : count === 1 ? "note" : "notes"}, ${links} ${links === 1 ? "link" : "links"}`
    : undefined;

  return (
    <Screen header={<ScreenHeader title="Knowledge graph" subtitle={subtitle} />}>
      {/* A pan to the right moves the graph. The back swipe starts at the edge only. */}
      <Stack.Screen options={{ fullScreenGestureEnabled: false }} />
      {data && count > 0 ? (
        <GraphCanvas data={data} />
      ) : (
        <ScreenScroll
          state={readState(graph)}
          loading={<EmptyState icon={Graph} title="Drawing the graph" />}
          onRetry={() => void graph.refetch()}
        >
          <EmptyState
            icon={Graph}
            title="No graph yet"
            text="Mention one note in another to connect them."
          />
        </ScreenScroll>
      )}
    </Screen>
  );
}

function GraphCanvas({ data }: { data: NotesGraphData }) {
  const T = useTheme();
  const headerHeight = useContext(HeaderHeightContext) ?? 0;
  const topInset = isIOS ? headerHeight : 0;
  const bottomInset = useBottomInset(FIT_MARGIN.end);
  const [size, setSize] = useState({ width: 0, height: 0 });

  // Live simulation state
  const nodesRef = useRef<SimNode[]>([]);
  const linkPairsRef = useRef<LinkPair[]>([]);
  const tickCountRef = useRef(0);
  const rafRef = useRef<number | null>(null);

  // The physics loop mutates node objects in place inside refs. Render must not
  // read those refs, so each frame publishes an immutable snapshot of what the
  // SVG draws; that snapshot is also what triggers the re-render.
  const [frame, setFrame] = useState<{ nodes: SimNode[]; settled: boolean }>({
    nodes: [],
    settled: false,
  });

  // Pan and zoom live on the UI thread. Held in React state they re-rendered
  // every node and edge on every finger movement, which is what made dragging
  // the graph crawl; as shared values the gesture only rewrites one transform
  // and never enters JS. The tap handler still reads them - a shared value is
  // readable from either side.
  const translateX = useSharedValue(0);
  const translateY = useSharedValue(0);
  const scale = useSharedValue(1);
  const startTranslateX = useSharedValue(0);
  const startTranslateY = useSharedValue(0);
  const startScale = useSharedValue(1);
  // The live gesture, held apart from the committed transform above. It moves
  // the view that holds the drawing rather than the drawing itself, which is
  // the whole point: react-native-svg caches its canvas as a bitmap and only
  // re-rasterises when a child invalidates, so sliding the parent view costs a
  // composite and nothing else. The gesture folds into the committed transform
  // when the finger lifts - one redraw per gesture instead of one per frame.
  const dX = useSharedValue(0);
  const dY = useSharedValue(0);
  const dS = useSharedValue(1);

  // The zoom at rest. Names and lines are drawn for it, so they keep their size.
  const [zoom, setZoom] = useState(1);
  // Everything stays in view until the reader takes over.
  const followsRef = useRef(true);
  const stopFollowing = () => {
    followsRef.current = false;
  };

  // The drawing stays where it is and the group inside it moves. A view
  // transform would be cheaper - it composites instead of redrawing - but
  // react-native-svg rasterises the whole SvgView into a bitmap of its own
  // size, so a canvas big enough to pan across is a bitmap big enough to
  // exhaust the heap. Animated props at least keep the gesture off the JS
  // thread: only this transform is rewritten, no React render runs.
  const { width, height } = size;
  const rootProps = useAnimatedProps(() => ({
    transform: `translate(${width / 2 + translateX.value}, ${height / 2 + translateY.value}) scale(${scale.value})`,
  }));

  const surfaceStyle = useAnimatedStyle(() => ({
    transform: [{ translateX: dX.value }, { translateY: dY.value }, { scale: dS.value }],
  }));

  // Committed on the UI thread, so the drawing's new transform and the view's
  // reset to neutral are applied in the same frame. Split across threads they
  // would land a frame apart and the graph would jump.
  const commitGesture = () => {
    "worklet";
    translateX.value = translateX.value * dS.value + dX.value;
    translateY.value = translateY.value * dS.value + dY.value;
    scale.value = scale.value * dS.value;
    dX.value = 0;
    dY.value = 0;
    dS.value = 1;
    runOnJS(setZoom)(scale.value);
  };

  const graphOpacity = useSharedValue(0);
  const graphAnimStyle = useAnimatedStyle(() => ({ opacity: graphOpacity.value }));

  const [selected, setSelected] = useState<SimNode | null>(null);

  const fitAll = useCallback(() => {
    const view = fitView(nodesRef.current, size, {
      top: topInset + FIT_MARGIN.end,
      bottom: bottomInset,
      left: FIT_MARGIN.side,
      right: FIT_MARGIN.side,
    });
    if (!view) return;
    translateX.value = view.x;
    translateY.value = view.y;
    scale.value = view.zoom;
    setZoom(view.zoom);
  }, [bottomInset, size, topInset, scale, translateX, translateY]);

  // Every published frame re-renders the whole drawing - several elements per
  // node, one per edge - and react-native-svg re-rasterises its canvas whenever
  // a child changes. That is worth paying while the layout is settling and not
  // one frame longer, so the loop stops dead when the positions come to rest.
  const animateRef = useRef<() => void>(() => {});
  animateRef.current = () => {
    for (let t = 0; t < TICKS_PER_FRAME && tickCountRef.current < MAX_TICKS; t++) {
      simulationTick(nodesRef.current, linkPairsRef.current);
      tickCountRef.current++;
    }
    const settling = tickCountRef.current < MAX_TICKS;

    // Cloned only while the positions are still moving; once settled the same
    // array is handed back, so the last frame allocates nothing.
    setFrame({
      nodes: settling ? nodesRef.current.map((n) => ({ ...n })) : nodesRef.current,
      settled: !settling,
    });
    if (followsRef.current) fitAll();

    rafRef.current = settling ? requestAnimationFrame(() => animateRef.current()) : null;
  };

  useEffect(() => {
    const nodes: SimNode[] = data.nodes.map((n) => ({ ...n, vx: 0, vy: 0 }));
    const idToIdx = new Map(nodes.map((n, i) => [n.id, i]));

    nodesRef.current = nodes;
    linkPairsRef.current = data.links
      .map((l) => ({ si: idToIdx.get(l.source)!, ti: idToIdx.get(l.target)! }))
      .filter((l) => l.si !== undefined && l.ti !== undefined && l.si !== l.ti);
    tickCountRef.current = 0;
    followsRef.current = true;

    graphOpacity.value = 0;
    graphOpacity.value = withTiming(1, { duration: 500 });

    rafRef.current = requestAnimationFrame(() => animateRef.current());

    return () => {
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
    };
  }, [data, graphOpacity]);

  // The first frames can run before the canvas knows its size.
  useEffect(() => {
    if (followsRef.current) fitAll();
  }, [fitAll]);

  const pan = Gesture.Pan()
    .minDistance(2)
    .onBegin(() => {
      startTranslateX.value = dX.value;
      startTranslateY.value = dY.value;
    })
    .onStart(() => {
      runOnJS(stopFollowing)();
    })
    .onUpdate((e) => {
      dX.value = startTranslateX.value + e.translationX;
      dY.value = startTranslateY.value + e.translationY;
    })
    .onEnd(commitGesture);

  const pinch = Gesture.Pinch()
    .onBegin(() => {
      startScale.value = dS.value;
    })
    .onStart(() => {
      runOnJS(stopFollowing)();
    })
    .onUpdate((e) => {
      // Clamped on the composite, not on the gesture's own factor, so the limit
      // means the same thing whatever zoom the gesture started from.
      dS.value = clampZoom(scale.value * startScale.value * e.scale) / scale.value;
    })
    .onEnd(commitGesture);

  const tap = Gesture.Tap()
    .maxDuration(250)
    .maxDistance(10)
    .onEnd((e) => {
      const nodes = nodesRef.current;
      if (nodes.length === 0) return;
      // Composite of what is drawn and what the view is still holding, so a tap
      // hits the node under the finger even mid-gesture.
      const s = scale.value * dS.value;
      const cx = width / 2 + translateX.value * dS.value + dX.value;
      const cy = height / 2 + translateY.value * dS.value + dY.value;
      const gx = (e.x - cx) / s;
      const gy = (e.y - cy) / s;

      let closest: SimNode | null = null;
      let closestDist = HIT_RADIUS / Math.min(s, 1);
      for (const node of nodes) {
        const d = Math.hypot(gx - node.x, gy - node.y);
        if (d < closestDist) {
          closestDist = d;
          closest = node;
        }
      }
      setSelected(closest);
    })
    .runOnJS(true);

  const composed = Gesture.Simultaneous(Gesture.Race(tap, pan), pinch);

  // Around the middle of the screen, which is what the reader looks at.
  const zoomBy = (factor: number) => {
    stopFollowing();
    const next = clampZoom(scale.value * factor);
    const ratio = next / scale.value;
    translateX.value *= ratio;
    translateY.value *= ratio;
    scale.value = next;
    setZoom(next);
  };

  return (
    <View
      style={styles.canvas}
      onLayout={(e) => {
        const { width: w, height: h } = e.nativeEvent.layout;
        setSize({ width: w, height: h });
      }}
    >
      <Animated.View style={[StyleSheet.absoluteFill, graphAnimStyle]}>
        <GestureDetector gesture={composed}>
          <View style={StyleSheet.absoluteFill}>
            {/* Screen-sized on purpose: the canvas size IS the bitmap size,
                and a canvas big enough to pan across is a bitmap big enough
                to exhaust the heap. Panning past its edge shows empty space
                until the finger lifts and the drawing is re-issued. */}
            <Animated.View style={[StyleSheet.absoluteFill, surfaceStyle]}>
              <Svg width={width} height={height}>
                <AnimatedG animatedProps={rootProps}>
                  <NoteGraphDrawing
                    nodes={frame.nodes}
                    links={data.links}
                    selected={selected}
                    zoom={zoom}
                    settled={frame.settled}
                  />
                </AnimatedG>
              </Svg>
            </Animated.View>
          </View>
        </GestureDetector>
      </Animated.View>

      {selected ? (
        <NodeCard node={selected} onClose={() => setSelected(null)} />
      ) : (
        <FloatingControls>
          <IconButton icon={Plus} label="Zoom in" onPress={() => zoomBy(ZOOM_STEP)} />
          <IconButton icon={Minus} label="Zoom out" onPress={() => zoomBy(1 / ZOOM_STEP)} />
          <IconButton
            icon={CornersOut}
            label="Show all"
            onPress={() => {
              followsRef.current = true;
              fitAll();
            }}
          />
        </FloatingControls>
      )}
      <View style={[styles.headerShade, { height: topInset, backgroundColor: T.pageBg }]} />
    </View>
  );
}

function NodeCard({ node, onClose }: { node: SimNode; onClose: () => void }) {
  const T = useTheme();
  const bottom = useBottomInset(SPACE.sm);
  return (
    <Animated.View
      entering={SlideInDown.duration(DURATION.base)}
      exiting={SlideOutDown.duration(DURATION.base)}
      style={[styles.card, floatingShadow(6), { backgroundColor: T.sheet, bottom }]}
    >
      <SurfaceLevelContext.Provider value="sheet">
        <View style={styles.cardHead}>
          <View style={styles.cardText}>
            <AppText variant="headline" numberOfLines={2}>
              {node.label}
            </AppText>
            <AppText variant="subhead" tone="secondary">
              {node.connections} {node.connections === 1 ? "link" : "links"}
            </AppText>
          </View>
          <IconButton
            icon={X}
            label="Close"
            tone="secondary"
            onPress={onClose}
            style={styles.cardClose}
          />
        </View>
        <Button
          full
          label="Open note"
          onPress={() => {
            onClose();
            router.push(`/notes/${node.id}` as any);
          }}
        />
      </SurfaceLevelContext.Provider>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  canvas: { flex: 1, overflow: "hidden" },
  // The header of iOS is transparent, and dots under its title would make it hard to read.
  headerShade: { position: "absolute", top: 0, left: 0, right: 0, opacity: 0.85 },
  card: {
    position: "absolute",
    left: SPACE.md,
    right: SPACE.md,
    gap: SPACE.lg,
    padding: GUTTER,
    borderRadius: RADIUS.sheet,
    borderCurve: "continuous",
  },
  cardHead: { flexDirection: "row", alignItems: "flex-start", gap: SPACE.sm },
  cardText: { flex: 1, minWidth: 0, gap: SPACE.xxs, paddingLeft: SPACE.xs },
  cardClose: { marginTop: -SPACE.sm, marginRight: -SPACE.sm },
});
