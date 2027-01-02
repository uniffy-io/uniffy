import { useEffect, useRef, useState } from "react";
import { AppState } from "react-native";
import { createCursorSender, type CursorSender } from "@shared/realtime/textCursors";
import {
  sourceOf,
  toSourceIndex,
  type ShownText,
  type TextSelection,
} from "@shared/mentions/shownText";
import type { DocSession } from "@shared/realtime/docSession";

/** Shows the others where this person writes, while `isWriting` and the app is in front. */
export function useOwnCursor(
  session: DocSession | null,
  shown: ShownText,
  { start, end }: TextSelection,
  isWriting: boolean,
): void {
  const [inFront, setInFront] = useState(() => AppState.currentState === "active");
  const sender = useRef<CursorSender | null>(null);

  useEffect(() => {
    if (!session) return;
    const made = createCursorSender(session);
    sender.current = made;
    // The app can stop before the next render, so the cursor goes right here.
    const states = AppState.addEventListener("change", (state) => {
      if (state !== "active") made.leave();
      setInFront(state === "active");
    });
    return () => {
      states.remove();
      made.dispose();
      sender.current = null;
    };
  }, [session]);

  useEffect(() => {
    if (!isWriting || !inFront) {
      sender.current?.leave();
      return;
    }
    sender.current?.move(() => ({
      source: sourceOf(shown),
      caret: { anchor: toSourceIndex(shown, start), head: toSourceIndex(shown, end) },
    }));
  }, [session, shown, start, end, isWriting, inFront]);
}
