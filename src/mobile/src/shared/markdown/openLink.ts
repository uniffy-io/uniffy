import { Linking } from "react-native";
import { getServerUrl } from "@core/config/serverUrl";
import { appPathForLink } from "@shared/lib/appLinks";
import { ownFileId } from "@shared/media/mediaSource";
import { openRoute } from "@shared/navigation/openRoute";

// An address comes from the text of another person, so it may not start any app.
const OPENABLE = /^(?:https?|mailto|tel):/i;

/** A link into this deployment opens its screen here, every other one leaves the app. */
export function openLink(address: string): void {
  const appPath = appPathForLink(address, getServerUrl());
  if (appPath) {
    openRoute(appPath);
    return;
  }
  const url = address.startsWith("/") ? `${getServerUrl()}${address}` : address;
  if (OPENABLE.test(url)) Linking.openURL(url).catch(() => {});
}

/** A file of this server opens on its own page, which can show and play it. */
export function openMedia(address: string): void {
  const fileId = ownFileId(address, getServerUrl());
  if (fileId) openRoute(`/files/${fileId}`);
  else openLink(address);
}
