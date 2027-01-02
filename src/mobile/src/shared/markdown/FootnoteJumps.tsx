import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import { AccessibilityInfo, StyleSheet, Text, View } from "react-native";
import type { StyleProp, ViewStyle } from "react-native";
import { ArrowUp } from "phosphor-react-native";
import { ScrollIntoViewContext } from "@shared/components/scrollIntoView";
import { Touch } from "@shared/components/Touch";
import { useTheme } from "@shared/hooks/useTheme";
import { createValueStore, useStoreValue } from "@shared/lib/valueStore";
import { withAlpha } from "@theme/colorUtils";
import { perPlatform } from "@theme/platform";
import { TOUCH } from "@theme/tokens";

const LIT_MS = 1600;
const BACK = 24;
const BACK_SLOP = (perPlatform(TOUCH) - BACK) / 2;

/** A footnote, or the words its mark stands in. */
type Place = `mark ${string}` | `note ${string}`;

type DrawAll = (then: () => void) => void;

function createJumps(drawAll: DrawAll) {
  const views = new Map<Place, View>();
  const lit = createValueStore<Place | null>(null);
  let timer: ReturnType<typeof setTimeout> | undefined;
  return {
    views,
    lit,
    drawAll,
    light: (place: Place) => {
      clearTimeout(timer);
      lit.set(place);
      timer = setTimeout(() => lit.set(null), LIT_MS);
    },
  };
}

const JumpsContext = createContext(createJumps(() => {}));
const WordsContext = createContext<React.RefObject<View | null>>({ current: null });

/** One per text, since each one counts its footnotes from the start. */
export function FootnoteScope({
  drawAll,
  children,
}: {
  /** Draws the rest of a long text and then goes on. Nothing happens when it is all there. */
  drawAll: DrawAll;
  children: React.ReactNode;
}) {
  const [jumps] = useState(() => createJumps(drawAll));
  return <JumpsContext.Provider value={jumps}>{children}</JumpsContext.Provider>;
}

function useJump(): (to: Place) => void {
  const { views, light, drawAll } = useContext(JumpsContext);
  const scrollIntoView = useContext(ScrollIntoViewContext);
  return useCallback(
    (to) => {
      const go = () => {
        const view = views.get(to);
        if (!view) return;
        scrollIntoView(view);
        light(to);
        AccessibilityInfo.sendAccessibilityEvent(view, "focus");
      };
      if (views.has(to)) go();
      else drawAll(go);
    },
    [views, light, drawAll, scrollIntoView],
  );
}

type JumpTargetProps = {
  places: readonly Place[];
  style?: StyleProp<ViewStyle>;
  children: React.ReactNode;
};

/** Where a jump can end. It stands out for a moment then. */
function JumpTarget({ places, style, children }: JumpTargetProps) {
  const T = useTheme();
  const { views, lit } = useContext(JumpsContext);
  const litPlace = useStoreValue(lit);
  const isLit = litPlace !== null && places.includes(litPlace);
  const view = useRef<View>(null);
  const names = places.join("\n");
  useEffect(() => {
    const own = view.current;
    const mine = names.split("\n") as Place[];
    if (!own) return;
    for (const place of mine) if (!views.has(place)) views.set(place, own);
    return () => {
      for (const place of mine) if (views.get(place) === own) views.delete(place);
    };
  }, [views, names]);
  return (
    <WordsContext.Provider value={view}>
      <View
        ref={view}
        collapsable={false}
        style={[styles.target, style, isLit && { backgroundColor: withAlpha(T.accentText, 0.2) }]}
      >
        {children}
      </View>
    </WordsContext.Provider>
  );
}

/** Words with marks of footnotes in them. */
export function MarkedWords({
  labels,
  children,
}: {
  labels: readonly string[];
  children: React.ReactNode;
}) {
  return <JumpTarget places={labels.map((label): Place => `mark ${label}`)}>{children}</JumpTarget>;
}

/** `[1]` inside of a sentence. */
export function FootnoteMark({ label }: { label: string }) {
  const T = useTheme();
  const { views } = useContext(JumpsContext);
  const words = useContext(WordsContext);
  const jump = useJump();
  return (
    <Text
      style={{ color: T.accentText }}
      onPress={() => {
        // A note can have several marks. The way back goes to the one that was used.
        if (words.current) views.set(`mark ${label}`, words.current);
        jump(`note ${label}`);
      }}
      suppressHighlighting
      accessibilityRole="link"
      accessibilityLabel={`Footnote ${label}`}
    >
      [{label}]
    </Text>
  );
}

/** One note at the end of a text, with the way back to its mark. */
export function FootnoteRow({
  label,
  style,
  children,
}: {
  label: string;
  style?: StyleProp<ViewStyle>;
  children: React.ReactNode;
}) {
  const T = useTheme();
  const jump = useJump();
  return (
    <JumpTarget places={[`note ${label}`]} style={style}>
      {children}
      <Touch
        borderless
        hitSlop={BACK_SLOP}
        style={styles.back}
        onPress={() => jump(`mark ${label}`)}
        accessibilityLabel={`Back to footnote ${label} in the text`}
      >
        <ArrowUp size={16} color={T.textDim} />
      </Touch>
    </JumpTarget>
  );
}

const styles = StyleSheet.create({
  target: { borderRadius: 6 },
  back: { width: BACK, height: BACK, alignItems: "center", justifyContent: "center" },
});
