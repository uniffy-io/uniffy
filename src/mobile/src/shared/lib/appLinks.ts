const APP_SCHEME = "uniffy:";

// Invitation mails carry the path of the web page.
const INVITATION_PATH = /^(?:\/auth)?\/accept-invite\/?$/;
const LIST_PATH = /^\/(?:notes|chat|files|projects|notifications)\/?$/;
const PROJECT_PATH = /^\/projects\/([^/?#]+)\/?$/;
const ID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const MESSAGE_HASH = new RegExp(`^#(${ID})$`);
// The day of a series has its date behind the id.
const ITEM_PATH = new RegExp(
  `^/(?:(?:notes|files|chat|projects/task)/${ID}|calendar/${ID}(?:__occurrence__[0-9-]+)?)$`,
);

/**
 * The app route for a link to this deployment's web app, or null when the phone has no screen
 * for it. Takes `uniffy://` links and links on the signed-in server's own origin, so a view link
 * copied on the web opens the same view here.
 */
export function appPathForLink(link: string, serverOrigin: string): string | null {
  let url: URL;
  try {
    url = new URL(link, serverOrigin);
  } catch {
    return null;
  }

  let path: string;
  if (url.protocol === APP_SCHEME) {
    // `uniffy://projects/1` parses with `projects` as the host.
    path = `/${url.host}${url.pathname}`.replace(/\/+$/, "");
  } else if (url.origin === new URL(serverOrigin).origin) {
    path = url.pathname;
  } else {
    return null;
  }

  if (path === "/calendar" || path === "/calendar/") {
    const calendarId = url.searchParams.get("calendar");
    return calendarId ? `/calendar?calendar=${encodeURIComponent(calendarId)}` : "/calendar";
  }
  if (/^\/calls(?:\/[^/?#]+)?\/?$/.test(path)) {
    const channelId = url.searchParams.get("channelId");
    return channelId ? `${path}?channelId=${encodeURIComponent(channelId)}` : path;
  }
  if (INVITATION_PATH.test(path)) {
    const token = url.searchParams.get("token");
    return token ? `/accept-invite?token=${encodeURIComponent(token)}` : "/accept-invite";
  }
  if (LIST_PATH.test(path)) {
    const list = path.replace(/\/$/, "");
    const folderId = list === "/files" ? url.searchParams.get("folder") : null;
    return folderId ? `/files?folder=${encodeURIComponent(folderId)}` : list;
  }
  if (ITEM_PATH.test(path)) {
    if (!path.startsWith("/chat/")) return path;
    // A reminder opens the conversation of an event to join its call.
    if (url.searchParams.get("call") === "join") return `${path}?call=join`;
    const message = MESSAGE_HASH.exec(url.hash)?.[1];
    return message ? `${path}?message=${message}` : path;
  }
  const project = PROJECT_PATH.exec(path);
  if (!project) return null;
  const viewId = url.searchParams.get("view");
  const base = `/projects/${project[1]}`;
  return viewId ? `${base}?view=${encodeURIComponent(viewId)}` : base;
}
