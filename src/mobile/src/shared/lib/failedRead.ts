import { Code, ConnectError } from "@connectrpc/connect";

/**
 * Whether a read failed and never brought anything. TanStack calls it pending again while a timer
 * repeats it, and a page that follows that would swap its error for a skeleton every few seconds.
 */
export function failedWithoutData(query: { data: unknown; isFetched: boolean }): boolean {
  return query.data === undefined && query.isFetched;
}

/**
 * What a page shows for its read. `isLoading` of the query is false while it waits for the network,
 * which is no failure: the read goes on by itself, and `LoadingState` says what it waits for.
 */
export function readState(query: {
  data: unknown;
  isPending: boolean;
  isEnabled: boolean;
}): "loading" | "error" | "ready" {
  if (query.data !== undefined && query.data !== null) return "ready";
  // A read that is turned off has nothing to ask for, such as a link without an id.
  return query.isPending && query.isEnabled ? "loading" : "error";
}

// A link with a broken id counts as an argument the server does not accept.
const GONE = new Set([Code.NotFound, Code.PermissionDenied, Code.InvalidArgument]);

/** Whether the server answered that there is no such item for this person. */
export function isGone(error: unknown): boolean {
  return error instanceof ConnectError && GONE.has(error.code);
}
