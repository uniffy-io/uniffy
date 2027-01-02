import { useCallback, useEffect, useMemo, useState } from "react";
import { Keyboard } from "react-native";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { Gesture } from "react-native-gesture-handler";
import {
  Easing,
  ReduceMotion,
  cancelAnimation,
  runOnJS,
  useAnimatedReaction,
  useReducedMotion,
  useSharedValue,
  withDelay,
  withRepeat,
  withSequence,
  withSpring,
  withTiming,
} from "react-native-reanimated";
import { HUB_CENTER, HUB_DOMAINS } from "@shared/navigation/domains";
import { STEP_DRAG, isOnDial, nearestStop, resist, stopAt } from "@shared/navigation/hubGeometry";
import type { Dial } from "@shared/navigation/hubGeometry";
import { holdHaptic, releaseHaptic, tickHaptic } from "@shared/navigation/hubHaptics";
import { SPRING } from "@theme/tokens";

const STOPS = HUB_DOMAINS.length;
const HINT_KEY = "@uniffy/hub_hint_seen";
// A finger that rests this long opens the wheel. Anything shorter is a tap.
const HOLD_MS = 320;
const DOUBLE_TAP_MS = 180;
const CANCEL_DRAG = 36;
const CLOSE_MS = 220;
const SCRIM_MS = 160;
const REDUCED_SCRIM_MS = 120;
const TAP_SPIN_DEG = 120;
const PRESSED_SCALE = 0.92;

type Phase = "closed" | "open" | "closing";

type HubOptions = {
  onSelect: (stop: number) => void;
  onPrevious: () => void;
  dial: Dial;
};

export type Hub = ReturnType<typeof useHub>;

/** State, motion and gestures of the domain wheel. */
export function useHub({ onSelect, onPrevious, dial }: HubOptions) {
  const reducedMotion = useReducedMotion();
  const [phase, setPhase] = useState<Phase>("closed");
  const [cancelling, setCancelling] = useState(false);
  const [showHint, setShowHint] = useState(false);

  /** Stop under the lens. A fraction while the wheel turns. */
  const turn = useSharedValue(HUB_CENTER);
  /** 0 below the edge of the screen, 1 in place. */
  const rise = useSharedValue(0);
  const scrim = useSharedValue(0);
  /** Downward travel of the finger. */
  const pull = useSharedValue(0);
  const spin = useSharedValue(0);
  const sway = useSharedValue(0);
  const press = useSharedValue(1);
  const isOpen = useSharedValue(false);
  const dragging = useSharedValue(false);
  const from = useSharedValue({ turn: HUB_CENTER, x: 0 });
  /** Size of the area the wheel opens in. */
  const stage = useSharedValue({ width: 0, height: 0 });

  useEffect(() => {
    AsyncStorage.getItem(HINT_KEY)
      .then((seen) => setShowHint(!seen))
      .catch(() => {});
  }, []);

  // Until the wheel was used once, the logo sways three times and mimes the drag that opens it.
  useEffect(() => {
    if (!showHint || phase !== "closed" || reducedMotion) return;
    sway.set(
      withRepeat(
        withSequence(
          withDelay(2400, withTiming(-7, { duration: 160 })),
          withTiming(7, { duration: 220 }),
          withTiming(-4, { duration: 180 }),
          withTiming(0, { duration: 160 }),
        ),
        3,
      ),
    );
    return () => {
      cancelAnimation(sway);
      sway.set(withTiming(0, { duration: 120 }));
    };
  }, [showHint, phase, reducedMotion, sway]);

  // The motion starts once the dial is mounted, so its first frame is the start of the way up.
  useEffect(() => {
    const fade = {
      duration: reducedMotion ? REDUCED_SCRIM_MS : SCRIM_MS,
      reduceMotion: ReduceMotion.Never,
    };
    if (phase === "open") {
      rise.set(reducedMotion ? 1 : withSpring(1, SPRING.rise));
      scrim.set(withTiming(1, fade));
      return;
    }
    if (phase !== "closing") return;
    rise.set(
      reducedMotion ? 0 : withTiming(0, { duration: CLOSE_MS, easing: Easing.in(Easing.quad) }),
    );
    scrim.set(withTiming(0, { ...fade, duration: reducedMotion ? REDUCED_SCRIM_MS : CLOSE_MS }));
    spin.set(withTiming(0, { duration: CLOSE_MS + 60 }));
    // Not in the callback of the animation: calling back from there can end the app on Android.
    const timer = setTimeout(() => {
      setPhase("closed");
      pull.set(0);
    }, CLOSE_MS + 20);
    return () => clearTimeout(timer);
  }, [phase, pull, reducedMotion, rise, scrim, spin]);

  const open = useCallback(
    (by: "tap" | "drag" | "hold") => {
      Keyboard.dismiss();
      if (by === "hold") holdHaptic();
      isOpen.set(true);
      if (by === "tap") {
        turn.set(HUB_CENTER);
        pull.set(0);
        if (!reducedMotion) spin.set(withSpring(TAP_SPIN_DEG, SPRING.rise));
      }
      setCancelling(false);
      setPhase("open");
    },
    [isOpen, pull, reducedMotion, spin, turn],
  );

  const close = useCallback(() => {
    isOpen.set(false);
    setPhase((current) => (current === "open" ? "closing" : current));
  }, [isOpen]);

  const settle = useCallback(
    (stop: number) => {
      turn.set(reducedMotion ? withTiming(stop, { duration: 80 }) : withSpring(stop, SPRING.snap));
    },
    [reducedMotion, turn],
  );

  const select = useCallback(
    (stop: number) => {
      setShowHint(false);
      AsyncStorage.setItem(HINT_KEY, "1").catch(() => {});
      settle(stop);
      close();
      onSelect(stop);
    },
    [close, onSelect, settle],
  );

  const toggle = useCallback(() => {
    if (isOpen.get()) close();
    else open("tap");
  }, [close, isOpen, open]);

  const previous = useCallback(() => {
    close();
    onPrevious();
  }, [close, onPrevious]);

  const release = useCallback(
    (stop: number, cancelled: boolean) => {
      if (cancelled) {
        settle(stop);
        close();
        return;
      }
      releaseHaptic();
      select(stop);
    },
    [close, select, settle],
  );

  useAnimatedReaction(
    () => nearestStop(turn.get(), STOPS),
    (stop, before) => {
      if (before !== null && stop !== before && dragging.get()) runOnJS(tickHaptic)();
    },
  );

  useAnimatedReaction(
    () => (dragging.get() ? pull.get() > CANCEL_DRAG : null),
    (cancels, before) => {
      if (cancels === null || cancels === (before ?? false)) return;
      runOnJS(setCancelling)(cancels);
      if (cancels) runOnJS(tickHaptic)();
    },
  );

  const { logoGesture, overlayGesture } = useMemo(() => {
    const turning = (opensBy?: "drag" | "hold") => {
      const pan = Gesture.Pan()
        .onBegin(() => {
          if (opensBy === "drag") press.set(withTiming(PRESSED_SCALE, { duration: 80 }));
        })
        .onFinalize(() => {
          if (opensBy === "drag") press.set(withSpring(1, SPRING.snap));
        })
        .onStart((e) => {
          dragging.set(true);
          if (opensBy && !isOpen.get()) {
            turn.set(HUB_CENTER);
            isOpen.set(true);
            runOnJS(open)(opensBy);
          }
          // The finger already moved when a drag is recognized. The wheel starts from there.
          from.set({ turn: turn.get(), x: e.translationX });
        })
        .onUpdate((e) => {
          const start = from.get();
          turn.set(resist(start.turn - (e.translationX - start.x) / STEP_DRAG, STOPS));
          pull.set(Math.max(0, e.translationY));
        })
        .onEnd((e, success) => {
          dragging.set(false);
          const cancelled = !success || e.translationY > CANCEL_DRAG;
          // Cancelled, the dial falls on from where the finger let it go.
          if (!cancelled) pull.set(withSpring(0, SPRING.snap));
          runOnJS(release)(nearestStop(turn.get(), STOPS), cancelled);
        });
      return opensBy === "hold" ? pan.activateAfterLongPress(HOLD_MS) : pan;
    };

    const tap = Gesture.Tap()
      .maxDuration(HOLD_MS)
      .onStart(() => {
        runOnJS(toggle)();
      });
    const doubleTap = Gesture.Tap()
      .numberOfTaps(2)
      .maxDelay(DOUBLE_TAP_MS)
      .onStart(() => {
        runOnJS(previous)();
      });
    // The items are found by their place. A gesture around them takes the touch away from any
    // button inside of it.
    const tapOpen = Gesture.Tap().onStart((e) => {
      const { width, height } = stage.get();
      const x = e.x - width / 2;
      const y = e.y - (height - dial.lens);
      const stop = stopAt(x, y, turn.get(), dial, STOPS);
      if (stop >= 0) runOnJS(select)(stop);
      else if (!isOnDial(x, y, dial)) runOnJS(close)();
    });
    return {
      logoGesture: Gesture.Race(
        turning("drag"),
        turning("hold"),
        Gesture.Exclusive(doubleTap, tap),
      ),
      overlayGesture: Gesture.Exclusive(turning(), tapOpen),
    };
  }, [
    close,
    dial,
    dragging,
    from,
    isOpen,
    open,
    press,
    previous,
    pull,
    release,
    select,
    stage,
    toggle,
    turn,
  ]);

  return {
    phase,
    cancelling,
    showHint,
    turn,
    rise,
    scrim,
    pull,
    spin,
    sway,
    press,
    stage,
    logoGesture,
    overlayGesture,
    toggle,
    close,
    previous,
    select,
  };
}
