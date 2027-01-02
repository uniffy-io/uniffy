import { createValueStore } from "@shared/lib/valueStore";
import type { ValueStore } from "@shared/lib/valueStore";

/**
 * `leaving` is still on screen while its content moves out. `dismissing` waits until the system has
 * taken the modal away.
 */
export type ModalStage = "hidden" | "shown" | "leaving" | "dismissing";

export type ModalSlot = {
  stage: ValueStore<ModalStage>;
  want: (wanted: boolean) => void;
  /** The content has moved out, so the modal itself can go. */
  contentLeft: () => void;
  /** The system has taken the modal away. */
  dismissed: () => void;
  /** The component went away with the modal still on screen, and no signal will follow. */
  unmounted: () => void;
  /** Runs when the modal is gone, and at once where nothing has to wait for that. */
  afterwards: (run: () => void) => void;
};

type Entry = {
  parent: Entry | null;
  stage: ValueStore<ModalStage>;
  wanted: boolean;
  contentIn: boolean;
  timer: ReturnType<typeof setTimeout> | undefined;
  after: (() => void)[];
};

/** Longer than any dismissal. Only a modal the system never presented gives no signal. */
export const LOST_SIGNAL_MS = 600;

/**
 * Decides which modal may be on screen. iOS presents one modal per level and drops the request for a
 * second one without a word, and a modal that is dismissed under another one takes only that one
 * away. So with `onePerLevel` a modal waits for the one before it, and leaves after those inside it.
 */
export function createModalOrder({ onePerLevel }: { onePerLevel: boolean }) {
  // In the order of the requests.
  const entries = new Set<Entry>();
  const owners = new WeakMap<ModalSlot, Entry>();
  let waiting: (() => void)[] = [];

  const onScreen = (entry: Entry) => entry.stage.get() !== "hidden";

  const levelIsFree = (entry: Entry) =>
    !onePerLevel ||
    ![...entries].some(
      (other) => other !== entry && other.parent === entry.parent && onScreen(other),
    );

  const holdsOthers = (entry: Entry) =>
    [...entries].some((other) => other.parent === entry && onScreen(other));

  const runAfter = (entry: Entry) => {
    const runs = entry.after;
    entry.after = [];
    for (const run of runs) run();
  };

  const finish = (entry: Entry) => {
    clearTimeout(entry.timer);
    entry.timer = undefined;
    entry.contentIn = false;
    entry.stage.set("hidden");
    if (!entry.wanted) entries.delete(entry);
    settle();
    runAfter(entry);
  };

  /** Moves one entry a step on. */
  const advance = (entry: Entry): boolean => {
    const wanted = entry.wanted && (!entry.parent || entry.parent.stage.get() === "shown");
    switch (entry.stage.get()) {
      case "hidden":
        if (!wanted || !levelIsFree(entry)) return false;
        entry.contentIn = true;
        entry.stage.set("shown");
        return true;
      case "shown":
        if (wanted) return false;
        entry.stage.set("leaving");
        return true;
      case "leaving":
        if (wanted) {
          entry.contentIn = true;
          entry.stage.set("shown");
          runAfter(entry);
          return true;
        }
        if (entry.contentIn || holdsOthers(entry)) return false;
        if (onePerLevel) {
          entry.stage.set("dismissing");
          entry.timer = setTimeout(() => finish(entry), LOST_SIGNAL_MS);
        } else {
          finish(entry);
        }
        return true;
      case "dismissing":
        return false;
    }
  };

  const isSettled = () =>
    ![...entries].some((entry) => ["leaving", "dismissing"].includes(entry.stage.get()));

  /** Runs as soon as no modal is on its way out. */
  const whenSettled = (run: () => void) => {
    waiting.push(run);
    runWaiting();
  };

  const runWaiting = () => {
    if (waiting.length === 0 || !isSettled()) return;
    const runs = waiting;
    waiting = [];
    for (const run of runs) run();
  };

  const settle = () => {
    while ([...entries].some(advance));
    runWaiting();
  };

  /** `removalMs`: how long the system takes to remove the modal when its component unmounts. */
  const createSlot = (level: ModalSlot | null, removalMs: number): ModalSlot => {
    const entry: Entry = {
      parent: (level && owners.get(level)) ?? null,
      stage: createValueStore<ModalStage>("hidden"),
      wanted: false,
      contentIn: false,
      timer: undefined,
      after: [],
    };
    const slot: ModalSlot = {
      stage: entry.stage,
      want: (wanted) => {
        if (wanted === entry.wanted) return;
        entry.wanted = wanted;
        if (wanted && !onScreen(entry)) {
          entries.delete(entry);
          entries.add(entry);
        }
        settle();
        if (!wanted && !onScreen(entry)) entries.delete(entry);
      },
      contentLeft: () => {
        entry.contentIn = false;
        settle();
      },
      dismissed: () => {
        if (entry.stage.get() === "dismissing") finish(entry);
      },
      unmounted: () => {
        entry.wanted = false;
        if (!onScreen(entry)) {
          entries.delete(entry);
          return;
        }
        if (!onePerLevel) {
          finish(entry);
          return;
        }
        clearTimeout(entry.timer);
        entry.stage.set("dismissing");
        entry.timer = setTimeout(() => finish(entry), removalMs);
      },
      afterwards: (run) => {
        if (onePerLevel && onScreen(entry)) entry.after.push(run);
        else run();
      },
    };
    owners.set(slot, entry);
    return slot;
  };

  return { createSlot, isSettled, whenSettled };
}
