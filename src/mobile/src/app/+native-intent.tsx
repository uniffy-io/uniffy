import { clearInitialURL, getLinkingURL } from "expo-linking";
import { getServerUrl, hydrateServerUrl } from "@core/config/serverUrl";
import { appPathForLink } from "@shared/lib/appLinks";
import { openFromOutside } from "@shared/navigation/openRoute";
import { inOwnTab } from "@shared/navigation/tabRoutes";
import { isIOS } from "@theme/platform";

/**
 * The router waits 150 ms for the link that started an Android app and then opens Home. This copy
 * is there at once, and it is cleared so the next start does not open it again.
 */
function takeAndroidLink(): string | null {
  if (isIOS) return null;
  const link = getLinkingURL();
  clearInitialURL();
  return link;
}

export async function redirectSystemPath({ path, initial }: { path: string; initial: boolean }) {
  const startLink = takeAndroidLink();
  if (initial) await hydrateServerUrl();
  const route = appPathForLink((initial && startLink) || path, getServerUrl()) ?? "/";
  if (initial) return inOwnTab(route);
  // The router would give the open page another id, or mount a second set of tabs.
  openFromOutside(route);
  return null;
}
