const PAUSE_MS = 3_000;
const PAUSE_MAX_MS = 15_000;

export interface PatientQuestion {
  /** Asks without waiting for the next turn. Resolves once that attempt ended. */
  askNow: () => Promise<void>;
  stop: () => void;
}

/**
 * Repeats `ask` with growing pauses until it says that there is an answer. Two attempts never run
 * at once, so `askNow` during one of them lets it end and asks again right after it.
 */
export function askUntilAnswered(ask: () => Promise<boolean>): PatientQuestion {
  let stopped = false;
  let pressed = false;
  let endPause: (() => void) | undefined;
  const waiting: (() => void)[] = [];

  const pause = (ms: number) =>
    new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => resolve(false), ms);
      endPause = () => {
        clearTimeout(timer);
        resolve(true);
      };
    });

  const run = async () => {
    let pauseMs = PAUSE_MS;
    while (!stopped) {
      pressed = false;
      const answered = await ask();
      if (answered || stopped) break;
      if (pressed) continue;
      for (const resolve of waiting.splice(0)) resolve();
      const cutShort = await pause(pauseMs);
      endPause = undefined;
      pauseMs = cutShort ? PAUSE_MS : Math.min(pauseMs * 2, PAUSE_MAX_MS);
    }
    stopped = true;
    for (const resolve of waiting.splice(0)) resolve();
  };
  void run();

  return {
    askNow: () =>
      new Promise((resolve) => {
        if (stopped) return resolve();
        waiting.push(resolve);
        pressed = true;
        endPause?.();
      }),
    stop: () => {
      stopped = true;
      endPause?.();
    },
  };
}
