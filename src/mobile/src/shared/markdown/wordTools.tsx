import React, { createContext, useContext, useEffect } from "react";
import { Text } from "react-native";
import type { View } from "react-native";
import { ScrollIntoViewContext } from "@shared/components/scrollIntoView";
import { useTheme } from "@shared/hooks/useTheme";
import type { SpokenAction } from "@shared/lib/spokenActions";
import { createValueStore, useStoreValue } from "@shared/lib/valueStore";
import type { Inline } from "@shared/markdown/markdownTree";
import { lettersOfWords, marksOfWords } from "@shared/markdown/wordMarks";

const LIT_MS = 1600;

type PlacedView = Text & { compareDocumentPosition: (other: Text) => number };
const FOLLOWING = 4;

/** Keeps the words of a text with the views that draw them, to scroll to one and to tell them apart. */
export function createShownWords() {
  const views = new Map<Text, readonly Inline[]>();
  const lit = createValueStore<string | null>(null);
  let scrollTo: (view: View) => void = () => {};
  let timer: ReturnType<typeof setTimeout> | undefined;
  const find = (fits: (words: readonly Inline[]) => boolean): Text[] =>
    [...views]
      .flatMap(([view, words]) => (fits(words) ? [view as PlacedView] : []))
      .sort((a, b) => (a.compareDocumentPosition(b) & FOLLOWING ? -1 : 1));
  return {
    /** The mark that stands out for a moment. */
    lit,
    add: (view: Text, words: readonly Inline[]) => {
      views.set(view, words);
      return () => {
        views.delete(view);
      };
    },
    scrollWith: (scroll: typeof scrollTo) => {
      scrollTo = scroll;
    },
    /** Scrolls to a mark and lets it stand out. */
    show: (id: string) => {
      const [first] = find((words) => marksOfWords(words).includes(id));
      if (!first) return;
      scrollTo(first as unknown as View);
      clearTimeout(timer);
      lit.set(id);
      timer = setTimeout(() => lit.set(null), LIT_MS);
    },
    /** Which one these words are among all that read the same. */
    placeOf: (view: Text, letters: string) =>
      find((words) => lettersOfWords(words) === letters).indexOf(view),
  };
}

/** The words of one paragraph, heading or cell. `place` counts those that read the same. */
export type HeldWords = { letters: string; place: number };

/** What a page offers on the words of its text. */
export type WordTools = {
  shown: ReturnType<typeof createShownWords>;
  onPressMark: (id: string) => void;
  /** What a finger that rests on words opens. */
  hold?: { label: string; open: (words: HeldWords) => void };
};

const WordToolsContext = createContext<WordTools | null>(null);
const NEVER_LIT = createValueStore<string | null>(null);

export function WordToolsScope({
  tools,
  children,
}: {
  tools: WordTools | undefined;
  children: React.ReactNode;
}) {
  const scrollIntoView = useContext(ScrollIntoViewContext);
  useEffect(() => tools?.shown.scrollWith(scrollIntoView), [tools, scrollIntoView]);
  return <WordToolsContext.Provider value={tools ?? null}>{children}</WordToolsContext.Provider>;
}

/** Makes words known to the page by the view that holds them, and tells what it offers on them. */
export function useWordTools(view: React.RefObject<Text | null>, words: readonly Inline[]) {
  const tools = useContext(WordToolsContext);
  const shown = tools?.shown;
  useEffect(() => {
    if (shown && view.current) return shown.add(view.current, words);
  }, [shown, view, words]);

  const hold = tools?.hold;
  const onHold = hold
    ? () => {
        const letters = lettersOfWords(words);
        const place = view.current ? tools.shown.placeOf(view.current, letters) : -1;
        hold.open({ letters, place: Math.max(0, place) });
      }
    : undefined;
  const mark = tools ? marksOfWords(words)[0] : undefined;
  const actions: SpokenAction[] = [
    ...(mark ? [{ label: "Open comment", onPress: () => tools?.onPressMark(mark) }] : []),
    ...(hold && onHold ? [{ label: hold.label, onPress: onHold }] : []),
  ];
  return { onHold, actions };
}

/** Words with a comment, as nested text. */
export function CommentWords({
  ids,
  quiet,
  onHold,
  children,
}: {
  ids: readonly string[];
  /** Inside of something that has a tap of its own. */
  quiet?: boolean;
  onHold?: () => void;
  children: React.ReactNode;
}) {
  const T = useTheme();
  const tools = useContext(WordToolsContext);
  const lit = useStoreValue(tools?.shown.lit ?? NEVER_LIT);
  const press =
    tools && !quiet
      ? { onPress: () => tools.onPressMark(ids[ids.length - 1]), onLongPress: onHold }
      : null;
  const isLit = lit !== null && ids.includes(lit);
  return (
    <Text
      {...press}
      suppressHighlighting
      style={{ backgroundColor: isLit ? T.commentLit : T.comment }}
    >
      {children}
    </Text>
  );
}
