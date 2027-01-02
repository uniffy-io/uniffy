import { BARE_SCREENS } from "@shared/navigation/rootScreens";
import { focusedRoute, rootStack } from "@shared/navigation/routeState";
import type { Route, RouteState } from "@shared/navigation/routeState";

/** A route a signed out person asked for, and the server it was asked on. */
export type WantedRoute = { path: string; server: string };

// Steps on the way into a session.
const ENTRY_SCREENS = new Set<string>([...BARE_SCREENS, "create-organization"]);
const SEGMENT_PARAM = /^\[(.+)\]$/;
const GROUP = /^\(.+\)$/;

/** A navigator that has not drawn yet names its screen in the params. */
function pendingChild({ screen, params }: Record<string, unknown>): Route | undefined {
  if (typeof screen !== "string") return undefined;
  return { name: screen, params: typeof params === "object" ? (params ?? undefined) : undefined };
}

/**
 * Path of the open route when it needs a session, else null. Home is where every sign-in ends, and a
 * path no screen stands for leads nowhere.
 */
export function routeBehindSignIn(state: RouteState | undefined): string | null {
  const segments: string[] = [];
  // Those of the page itself. The params around it are for the navigators.
  let params: Record<string, unknown> = {};
  let route = focusedRoute(rootStack(state));
  while (route) {
    segments.push(...route.name.split("/"));
    params = { ...route.params };
    route = focusedRoute(route.state) ?? pendingChild(params);
  }
  if (segments.length === 0 || ENTRY_SCREENS.has(segments[0])) return null;
  if (segments.includes("+not-found")) return null;

  const path: string[] = [];
  for (const segment of segments) {
    if (GROUP.test(segment) || segment === "index") continue;
    const name = SEGMENT_PARAM.exec(segment)?.[1];
    if (!name) {
      path.push(segment);
      continue;
    }
    const value = params[name];
    if (typeof value !== "string" || !value) return null;
    path.push(encodeURIComponent(value));
    delete params[name];
  }
  if (path.length === 0) return null;

  const query = Object.entries(params)
    .filter((entry): entry is [string, string] => typeof entry[1] === "string")
    .map(([name, value]) => `${encodeURIComponent(name)}=${encodeURIComponent(value)}`)
    .join("&");
  return `/${path.join("/")}${query ? `?${query}` : ""}`;
}

/**
 * Whether the session that begins can be the one the route was asked for. An invitation makes a new
 * account, a new organization holds nothing yet, and another server does not know the content.
 */
export function opensAfterSignIn(
  wanted: WantedRoute,
  { server, signedInOn }: { server: string; signedInOn: string | undefined },
): boolean {
  return (
    wanted.server === server &&
    signedInOn !== "accept-invite" &&
    signedInOn !== "create-organization"
  );
}
