import { Code, ConnectError, type Interceptor } from "@connectrpc/connect";

// One call that the server never answers must not make the whole app read again without end.
const REST_MS = 30_000;
const CLOCK_MS = 250;

const listeners = new Set<() => void>();
let silent = false;
let toldAt = 0;
let telling: ReturnType<typeof setTimeout> | undefined;

/**
 * Runs the callback once the server answers again after a request got no answer. The phone tells
 * late that its network is gone, and nobody tells that the server was down.
 */
export function onServerReturn(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function answered(): void {
  if (!silent || telling) return;
  telling = setTimeout(
    () => {
      telling = undefined;
      silent = false;
      toldAt = Date.now();
      for (const listener of listeners) listener();
    },
    Math.max(0, toldAt + REST_MS - Date.now()),
  );
}

/** The deadline of a call and a caller who gives up both end its signal, without a reason. */
function ranOut(req: Parameters<ReturnType<Interceptor>>[0], startedAt: number): boolean {
  const limitMs = Number(req.header.get("Connect-Timeout-Ms") ?? Infinity);
  return Date.now() - startedAt >= limitMs - CLOCK_MS;
}

/** Watches every unary call for a server that is silent, and for its first answer after that. */
export const watchServer: Interceptor = (next) => async (req) => {
  const startedAt = Date.now();
  try {
    const response = await next(req);
    answered();
    return response;
  } catch (error) {
    // Only what the server wrote is a ConnectError in here.
    if (error instanceof ConnectError && error.code !== Code.Unavailable) answered();
    else if (!req.signal.aborted || ranOut(req, startedAt)) silent = true;
    throw error;
  }
};
