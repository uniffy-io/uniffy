import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { StyleSheet, View, useWindowDimensions } from "react-native";
import type {
  FlatList,
  NativeScrollEvent,
  NativeSyntheticEvent,
  StyleProp,
  ViewStyle,
} from "react-native";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import Animated, { runOnJS, useAnimatedStyle, useSharedValue } from "react-native-reanimated";
import type { SharedValue } from "react-native-reanimated";
import * as Haptics from "expo-haptics";
import { HeaderHeightContext } from "expo-router/react-navigation";
import { FolderSimple } from "phosphor-react-native";
import type { AccessMode } from "@uniffy/proto/common/v1/common_pb";
import { AppText } from "@shared/components/AppText";
import { useTheme } from "@shared/hooks/useTheme";
import { NoteGlyph } from "@features/notes/components/NoteGlyph";
import { useNoteMove } from "@features/notes/useNoteMove";
import { accessAfterMove, placementOf } from "@features/notes/noteTree";
import type { NotePlacement, TreeNode } from "@features/notes/noteTree";
import { isIOS } from "@theme/platform";
import { floatingShadow } from "@theme/shadow";
import { RADIUS, SPACE } from "@theme/tokens";

export type DragNote = NotePlacement & {
  title: string;
  isCanvas: boolean;
  isFolder: boolean;
  icon: TreeNode["icon"];
};

export type DropFolder = { id: string; accessMode: number; parentId: string | null };

export function toDragNote(node: TreeNode): DragNote {
  return {
    ...placementOf(node),
    title: node.title,
    isCanvas: node.isCanvas,
    isFolder: node.type === "folder",
    icon: node.icon,
  };
}

const DRAG_ACTIVATE_MS = 280;
// Window-edge bands that trigger auto-scroll. Generous on purpose: the top band
// overlaps the header chrome, where "keep scrolling up" is the only sane intent.
const AUTO_SCROLL_EDGE = 170;
const AUTO_SCROLL_STEP = 12;
const AUTO_SCROLL_INTERVAL_MS = 16;
const GHOST_ICON = 20;

// Which move a drop would perform, or null when it cannot change anything (the
// folder the note is already in) or would put a folder inside its own child.
// Deeper cycles are refused by the server, which the move surfaces.
function dropPlan(note: DragNote, folder: DropFolder): { targetAccessMode?: AccessMode } | null {
  if (folder.id === note.id || folder.id === note.parentId) return null;
  if (folder.parentId === note.id) return null;
  return { targetAccessMode: accessAfterMove(note.accessMode, folder.accessMode) };
}

type DragApi = {
  ghostX: SharedValue<number>;
  ghostY: SharedValue<number>;
  beginDrag: (note: DragNote, x: number, y: number) => void;
  updateDrag: (x: number, y: number) => void;
  finishDrag: () => void;
  cancelDrag: () => void;
  registerTarget: (id: string, ref: React.RefObject<View | null>, folder: DropFolder) => void;
  unregisterTarget: (id: string) => void;
  setListRef: (node: FlatList<any> | null) => void;
  onListScroll: (e: NativeSyntheticEvent<NativeScrollEvent>) => void;
};

const DragApiContext = createContext<DragApi | null>(null);
// Split contexts: rows care which note lifted, drop targets care which folder
// is hovered. One combined context re-rendered every mounted row on every
// hover-target change mid-drag.
const DraggingIdContext = createContext<string | null>(null);
const ActiveDropIdContext = createContext<string | null>(null);

function useNoteDragApi(): DragApi {
  const api = useContext(DragApiContext);
  if (!api) throw new Error("NoteDrag components must be rendered inside NoteDragProvider");
  return api;
}

/** Hands the screen the FlatList wiring auto-scroll needs during a drag. */
export function useNoteDragList() {
  const { setListRef, onListScroll } = useNoteDragApi();
  return { setListRef, onListScroll };
}

type TargetEntry = { ref: React.RefObject<View | null>; folder: DropFolder };
type TargetRect = { x: number; y: number; w: number; h: number; atOffset: number };

export function NoteDragProvider({ children }: { children: React.ReactNode }) {
  const T = useTheme();
  const { height: windowHeight } = useWindowDimensions();
  const { move } = useNoteMove();

  const [dragNote, setDragNote] = useState<DragNote | null>(null);
  const [activeDropId, setActiveDropId] = useState<string | null>(null);
  const dragNoteRef = useRef<DragNote | null>(null);
  const activeDropIdRef = useRef<string | null>(null);

  const targetsRef = useRef(new Map<string, TargetEntry>());
  const rectsRef = useRef(new Map<string, TargetRect>());

  const scrollRef = useRef<FlatList<any> | null>(null);
  const scrollOffsetRef = useRef(0);
  const scrollMaxRef = useRef(Number.MAX_SAFE_INTEGER);
  // On iOS the list starts below its transparent header, at a negative offset. The header is at
  // its full height only there, so the largest one seen marks the start.
  const headerHeight = useContext(HeaderHeightContext) ?? 0;
  const scrollMinRef = useRef(0);
  useEffect(() => {
    if (isIOS) scrollMinRef.current = Math.min(scrollMinRef.current, -headerHeight);
  }, [headerHeight]);
  const autoScrollTimer = useRef<ReturnType<typeof setInterval> | null>(null);
  const autoScrollDir = useRef(0);
  const lastPointRef = useRef({ x: 0, y: 0 });

  const ghostX = useSharedValue(0);
  const ghostY = useSharedValue(0);
  // Gesture coordinates are window-based; the ghost is positioned inside this
  // container, so its window origin is subtracted per frame.
  const containerX = useSharedValue(0);
  const containerY = useSharedValue(0);
  const containerRef = useRef<View | null>(null);

  const measureTarget = useCallback((id: string) => {
    targetsRef.current.get(id)?.ref.current?.measureInWindow((x, y, w, h) => {
      rectsRef.current.set(id, { x, y, w, h, atOffset: scrollOffsetRef.current });
    });
  }, []);

  const setActive = useCallback((id: string | null) => {
    if (activeDropIdRef.current === id) return;
    activeDropIdRef.current = id;
    setActiveDropId(id);
    if (id) Haptics.selectionAsync();
  }, []);

  const hitTest = useCallback(
    (x: number, y: number) => {
      const note = dragNoteRef.current;
      if (!note) return;
      let hit: string | null = null;
      for (const [id, r] of rectsRef.current) {
        // Rects were measured at drag start; list rows shift as one block with
        // the scroll offset, so the delta corrects them without re-measuring.
        const top = r.y - (scrollOffsetRef.current - r.atOffset);
        if (x >= r.x && x <= r.x + r.w && y >= top && y <= top + r.h) {
          const folder = targetsRef.current.get(id)?.folder;
          if (folder && dropPlan(note, folder)) hit = id;
          break;
        }
      }
      setActive(hit);
    },
    [setActive],
  );

  const stopAutoScroll = useCallback(() => {
    if (autoScrollTimer.current) {
      clearInterval(autoScrollTimer.current);
      autoScrollTimer.current = null;
    }
    autoScrollDir.current = 0;
  }, []);

  const autoScrollTick = useCallback(() => {
    const next = Math.min(
      Math.max(
        scrollOffsetRef.current + autoScrollDir.current * AUTO_SCROLL_STEP,
        scrollMinRef.current,
      ),
      scrollMaxRef.current,
    );
    if (next === scrollOffsetRef.current) return;
    scrollOffsetRef.current = next;
    scrollRef.current?.scrollToOffset({ offset: next, animated: false });
    // The finger is stationary while content moves beneath it, so the hover
    // target has to be re-derived on every scrolled frame.
    hitTest(lastPointRef.current.x, lastPointRef.current.y);
  }, [hitTest]);

  const updateAutoScroll = useCallback(
    (y: number) => {
      let dir = 0;
      if (y < AUTO_SCROLL_EDGE) dir = -1;
      else if (y > windowHeight - AUTO_SCROLL_EDGE) dir = 1;
      if (dir === autoScrollDir.current) return;
      stopAutoScroll();
      autoScrollDir.current = dir;
      if (dir !== 0) {
        autoScrollTimer.current = setInterval(autoScrollTick, AUTO_SCROLL_INTERVAL_MS);
      }
    },
    [windowHeight, stopAutoScroll, autoScrollTick],
  );

  const onListScroll = useCallback((e: NativeSyntheticEvent<NativeScrollEvent>) => {
    const { contentOffset, contentSize, layoutMeasurement } = e.nativeEvent;
    scrollOffsetRef.current = contentOffset.y;
    scrollMaxRef.current = Math.max(0, contentSize.height - layoutMeasurement.height);
  }, []);

  const beginDrag = useCallback(
    (note: DragNote, x: number, y: number) => {
      dragNoteRef.current = note;
      lastPointRef.current = { x, y };
      setDragNote(note);
      Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
      containerRef.current?.measureInWindow((cx, cy) => {
        containerX.value = cx;
        containerY.value = cy;
      });
      rectsRef.current.clear();
      for (const id of targetsRef.current.keys()) measureTarget(id);
    },
    [measureTarget, containerX, containerY],
  );

  const updateDrag = useCallback(
    (x: number, y: number) => {
      if (!dragNoteRef.current) return;
      lastPointRef.current = { x, y };
      hitTest(x, y);
      updateAutoScroll(y);
    },
    [hitTest, updateAutoScroll],
  );

  const resetDrag = useCallback(() => {
    stopAutoScroll();
    dragNoteRef.current = null;
    activeDropIdRef.current = null;
    setDragNote(null);
    setActiveDropId(null);
  }, [stopAutoScroll]);

  const performDrop = useCallback(
    (note: DragNote, folder: DropFolder) => {
      const plan = dropPlan(note, folder);
      if (!plan) return;
      move(
        {
          from: placementOf(note),
          targetAccessMode: plan.targetAccessMode,
          parentId: folder.id,
        },
        () => void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success),
      );
    },
    [move],
  );

  const finishDrag = useCallback(() => {
    const note = dragNoteRef.current;
    const dropId = activeDropIdRef.current;
    if (note && dropId) {
      const folder = targetsRef.current.get(dropId)?.folder;
      if (folder) performDrop(note, folder);
    }
    resetDrag();
  }, [performDrop, resetDrag]);

  const registerTarget = useCallback(
    (id: string, ref: React.RefObject<View | null>, folder: DropFolder) => {
      targetsRef.current.set(id, { ref, folder });
      // A row mounting mid-drag (auto-scroll pulled it on screen) still needs a
      // rect; wait a frame so it has a layout to measure.
      if (dragNoteRef.current) requestAnimationFrame(() => measureTarget(id));
    },
    [measureTarget],
  );

  const unregisterTarget = useCallback((id: string) => {
    targetsRef.current.delete(id);
    rectsRef.current.delete(id);
  }, []);

  const setListRef = useCallback((node: FlatList<any> | null) => {
    scrollRef.current = node;
  }, []);

  useEffect(() => stopAutoScroll, [stopAutoScroll]);

  const api = useMemo(
    () => ({
      ghostX,
      ghostY,
      beginDrag,
      updateDrag,
      finishDrag,
      cancelDrag: resetDrag,
      registerTarget,
      unregisterTarget,
      setListRef,
      onListScroll,
    }),
    [
      ghostX,
      ghostY,
      beginDrag,
      updateDrag,
      finishDrag,
      resetDrag,
      registerTarget,
      unregisterTarget,
      setListRef,
      onListScroll,
    ],
  );

  const ghostStyle = useAnimatedStyle(() => ({
    transform: [
      { translateX: ghostX.value - containerX.value - 16 },
      { translateY: ghostY.value - containerY.value - 60 },
    ],
  }));

  return (
    <DragApiContext.Provider value={api}>
      <DraggingIdContext.Provider value={dragNote?.id ?? null}>
        <ActiveDropIdContext.Provider value={activeDropId}>
          <View ref={containerRef} collapsable={false} style={styles.fill}>
            {children}
            {dragNote ? (
              <Animated.View
                pointerEvents="none"
                style={[
                  styles.ghost,
                  floatingShadow(6),
                  { backgroundColor: T.surfaceHover },
                  ghostStyle,
                ]}
              >
                {dragNote.isFolder ? (
                  <FolderSimple size={GHOST_ICON} color={T.textDim} />
                ) : (
                  <NoteGlyph
                    icon={dragNote.icon}
                    isCanvas={dragNote.isCanvas}
                    size={GHOST_ICON}
                    color={T.textDim}
                  />
                )}
                <AppText variant="subhead" weight="semibold" numberOfLines={1} style={styles.title}>
                  {dragNote.title || "Untitled"}
                </AppText>
              </Animated.View>
            ) : null}
          </View>
        </ActiveDropIdContext.Provider>
      </DraggingIdContext.Provider>
    </DragApiContext.Provider>
  );
}

export function DraggableNote({
  note,
  children,
  style,
}: {
  note: DragNote;
  children: React.ReactNode;
  style?: StyleProp<ViewStyle>;
}) {
  const { ghostX, ghostY, beginDrag, updateDrag, finishDrag, cancelDrag } = useNoteDragApi();
  const draggingId = useContext(DraggingIdContext);

  // Until the hold elapses the pan stays inactive, so taps reach the row and a
  // moving finger lets the list's scroll gesture win.
  const pan = Gesture.Pan()
    .activateAfterLongPress(DRAG_ACTIVATE_MS)
    .onStart((e) => {
      ghostX.value = e.absoluteX;
      ghostY.value = e.absoluteY;
      runOnJS(beginDrag)(note, e.absoluteX, e.absoluteY);
    })
    .onUpdate((e) => {
      ghostX.value = e.absoluteX;
      ghostY.value = e.absoluteY;
      runOnJS(updateDrag)(e.absoluteX, e.absoluteY);
    })
    .onEnd(() => {
      runOnJS(finishDrag)();
    })
    .onFinalize((_e, success) => {
      if (!success) runOnJS(cancelDrag)();
    });

  return (
    <GestureDetector gesture={pan}>
      <View collapsable={false} style={[style, draggingId === note.id && styles.dragSource]}>
        {children}
      </View>
    </GestureDetector>
  );
}

export function FolderDropTarget({
  folder,
  children,
  style,
}: {
  folder: DropFolder;
  children: (active: boolean) => React.ReactNode;
  style?: StyleProp<ViewStyle>;
}) {
  const { registerTarget, unregisterTarget } = useNoteDragApi();
  const activeDropId = useContext(ActiveDropIdContext);
  const ref = useRef<View | null>(null);

  const spec = useMemo(
    () => ({ id: folder.id, accessMode: folder.accessMode, parentId: folder.parentId }),
    [folder.id, folder.accessMode, folder.parentId],
  );
  useEffect(() => {
    registerTarget(spec.id, ref, spec);
    return () => unregisterTarget(spec.id);
  }, [spec, registerTarget, unregisterTarget]);

  return (
    <View ref={ref} collapsable={false} style={style}>
      {children(activeDropId === folder.id)}
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  ghost: {
    position: "absolute",
    top: 0,
    left: 0,
    flexDirection: "row",
    alignItems: "center",
    gap: SPACE.sm,
    maxWidth: 260,
    paddingHorizontal: SPACE.lg,
    paddingVertical: SPACE.md,
    borderRadius: RADIUS.menu,
    borderCurve: "continuous",
  },
  title: { flexShrink: 1 },
  dragSource: { opacity: 0.35 },
});
