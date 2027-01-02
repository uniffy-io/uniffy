/** The part of a navigation state that is there before the navigators have drawn, too. */
export type RouteState = { key?: string; index?: number; routes: readonly Route[] };
export type Route = { key?: string; name: string; params?: object; state?: RouteState };

const ROOT_SLOT = "__root";

export function focusedRoute(state: RouteState | undefined): Route | undefined {
  return state?.routes[state.index ?? state.routes.length - 1];
}

/** The stack of the app. The router keeps it in a slot of its own. */
export function rootStack(state: RouteState | undefined): RouteState | undefined {
  const [first] = state?.routes ?? [];
  return first?.name === ROOT_SLOT ? first.state : state;
}
