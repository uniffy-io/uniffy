import {
  QueryClient,
  type InvalidateOptions,
  type InvalidateQueryFilters,
  type Query,
  type QueryKey,
} from "@tanstack/react-query";

/** True until the server has answered once. Data the app wrote before that carries the date 0. */
export function isUnanswered({ state }: Query): boolean {
  return state.data === undefined || state.dataUpdatedAt === 0;
}

/**
 * The server may have read its data before a change that is announced during a first read. TanStack
 * drops the announcement then, so this client lets the read finish and asks once more after it.
 */
export class AppQueryClient extends QueryClient {
  private readonly repeats = new WeakMap<Query, Promise<void>>();

  override async invalidateQueries<TTaggedQueryKey extends QueryKey = QueryKey>(
    filters: InvalidateQueryFilters<TTaggedQueryKey> = {},
    options?: InvalidateOptions,
  ): Promise<void> {
    const first = this.getQueryCache()
      .findAll(filters)
      .filter((query) => isUnanswered(query) && query.state.fetchStatus === "fetching");
    if (first.length === 0 || filters.refetchType === "none")
      return super.invalidateQueries(filters, options);
    const { predicate } = filters;
    await Promise.all([
      super.invalidateQueries(
        {
          ...filters,
          predicate: (query) => !first.includes(query) && (predicate?.(query) ?? true),
        } as InvalidateQueryFilters<TTaggedQueryKey>,
        options,
      ),
      ...first.map((query) => this.readAgain(query)),
    ]);
  }

  private readAgain(query: Query): Promise<void> {
    const waiting = this.repeats.get(query);
    if (waiting) return waiting;
    const repeat = Promise.resolve(query.promise).then(
      () => {
        this.repeats.delete(query);
        return super.invalidateQueries({ queryKey: query.queryKey, exact: true });
      },
      // Called off or failed. Whoever reads next asks after the change.
      () => void this.repeats.delete(query),
    );
    this.repeats.set(query, repeat);
    return repeat;
  }
}
