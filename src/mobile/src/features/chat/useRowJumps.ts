import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { FlatList } from "react-native";
import { createValueStore } from "@shared/lib/valueStore";
import { rowIndexOf } from "@features/chat/conversationRows";
import type { ConversationRow } from "@features/chat/conversationRows";

const LIT_MS = 1800;
const STEP_MS = 50;
const STEPS = 40;
// A new row has its place in the list a moment before the screen can scroll that far.
const LAST_STEPS = 4;

type RowPlace = { index: number; highestMeasuredFrameIndex: number };

/** Scrolls a transcript to one of its messages, which then stands out for a moment. */
export function useRowJumps(
  listRef: React.RefObject<FlatList<ConversationRow> | null>,
  rows: ConversationRow[],
) {
  const [lit] = useState(() => createValueStore<string | null>(null));
  const light = useRef<ReturnType<typeof setTimeout>>(undefined);
  const step = useRef<ReturnType<typeof setInterval>>(undefined);
  const unknown = useRef(false);
  useEffect(
    () => () => {
      clearTimeout(light.current);
      clearInterval(step.current);
    },
    [],
  );

  // Messages arrive while a jump is on its way, so each step looks for its row again.
  const shown = useRef(rows);
  useLayoutEffect(() => {
    shown.current = rows;
  }, [rows]);

  const scrollTo = useCallback(
    (messageId: string, animated: boolean): boolean => {
      const index = rowIndexOf(shown.current, messageId);
      if (index < 0) return true;
      unknown.current = false;
      listRef.current?.scrollToIndex({ index, viewPosition: 0.5, animated });
      return !unknown.current;
    },
    [listRef],
  );

  // The list knows the place of a row only once it drew all rows before it. So it goes to the last
  // one it knows, and draws on from there.
  const onScrollToIndexFailed = useCallback(
    ({ index, highestMeasuredFrameIndex }: RowPlace) => {
      unknown.current = true;
      const known = Math.max(0, highestMeasuredFrameIndex);
      if (known < index) listRef.current?.scrollToIndex({ index: known, animated: false });
    },
    [listRef],
  );

  /** False for a message that is not loaded. */
  const jumpTo = useCallback(
    (messageId: string | undefined): boolean => {
      const row = messageId ? rows[rowIndexOf(rows, messageId)] : undefined;
      if (!messageId || !row) return false;
      const lightUp = () => {
        clearTimeout(light.current);
        lit.set(row.message.id);
        light.current = setTimeout(() => lit.set(null), LIT_MS);
      };
      clearInterval(step.current);
      lightUp();
      if (scrollTo(messageId, true)) return true;
      let left = STEPS;
      step.current = setInterval(() => {
        if (scrollTo(messageId, false)) left = Math.min(left, LAST_STEPS);
        if (--left > 0) return;
        clearInterval(step.current);
        lightUp();
      }, STEP_MS);
      return true;
    },
    [rows, lit, scrollTo],
  );

  return { jumpTo, onScrollToIndexFailed, lit };
}
