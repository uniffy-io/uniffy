import { router } from "expo-router";
import type { Href, useNavigationContainerRef } from "expo-router";
import { CommonActions, StackActions } from "expo-router/react-navigation";
import { focusedRoute, rootStack } from "@shared/navigation/routeState";
import type { Route, RouteState } from "@shared/navigation/routeState";
import { coversTabs, firstScreenAt, inTab, ownTab } from "@shared/navigation/tabRoutes";
import type { TabName } from "@shared/navigation/tabRoutes";

type Navigation = ReturnType<typeof useNavigationContainerRef>;

const TABS = "(tabs)";
let navigation: Navigation | null = null;

/** Called by the root layout, since links are also opened outside of React. */
export function bindNavigation(container: Navigation): void {
  navigation = container;
}

/** The open tab, and whether a screen of the root stack lies over it. */
function place(): { tab?: Route; covered: boolean } {
  const stack = rootStack(navigation?.getRootState() as RouteState | undefined);
  const tabs = stack?.routes.find(({ name }) => name === TABS);
  return { tab: focusedRoute(tabs?.state), covered: focusedRoute(stack)?.name !== TABS };
}

/**
 * Opens a page in the stack of the open tab, or a domain at its first screen. From a form over the
 * tabs it takes the form away, since a push would mount a second set of tabs on top of it.
 */
export function openRoute(path: string): void {
  if (openFirstScreen(path)) return;
  const { tab, covered } = place();
  if (!covered || coversTabs(path)) {
    router.push(path as Href);
    return;
  }
  const target = (tab?.name as TabName | undefined) ?? ownTab(path);
  router.dismissTo(inTab(path, target) as Href, { withAnchor: true });
}

/** Opens a link from outside of the app in its own domain, with the first screen of it below. */
export function openFromOutside(path: string): void {
  if (openFirstScreen(path)) return;
  if (coversTabs(path)) {
    router.push(path as Href);
    return;
  }
  const href = inTab(path, ownTab(path)) as Href;
  if (place().covered) router.dismissTo(href, { withAnchor: true });
  // The page that is open already stays the same one.
  else router.navigate(href, { withAnchor: true });
}

function openFirstScreen(path: string): boolean {
  const first = firstScreenAt(path);
  if (!first) return false;
  const { tab, screen, params } = first;
  if (navigation?.isReady()) {
    navigation.dispatch(
      StackActions.popTo(TABS, { screen: tab, params: { screen, params, pop: true } }),
    );
  }
  return true;
}

/** Gives the page below a form another id, when the form saved its item under a new one. */
export function renamePageBelow(screen: string, id: string): void {
  const stack = place().tab?.state;
  const page = focusedRoute(stack);
  if (page?.name !== screen || !page.key) return;
  navigation?.dispatch({
    ...CommonActions.setParams({ id }),
    source: page.key,
    target: stack?.key,
  });
}
