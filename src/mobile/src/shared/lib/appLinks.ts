const APP_SCHEME = "uniffy:";

const ID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const ITEM = new RegExp(`^${ID}$`);
// The day of a series has its date behind the id.
const EVENT = new RegExp(`^${ID}(?:__occurrence__[0-9-]+)?$`);

/** What a value has to look like. A name that is missing here stands for any text. */
const SHAPES: Readonly<Record<string, RegExp>> = {
  id: ITEM,
  noteId: ITEM,
  projectId: ITEM,
  taskId: ITEM,
  userId: ITEM,
  channelId: ITEM,
  event: EVENT,
  eventId: EVENT,
  message: ITEM,
  call: /^join$/,
  tab: /^(?:threads|unread)$/,
  section: /^(?:appearance|calls|notifications|organization|security)$/,
};

/**
 * Addresses, each with the page that opens when that is another one. `:name` has to be there, a name
 * without a colon goes along when it is. The first address that fits counts.
 */
const ADDRESSES: readonly (string | readonly [address: string, page: string])[] = [
  "/",
  "/notes",
  "/notes/graph",
  "/notes/trash",
  "/notes/:id",
  "/notes/folder/:id",
  ["/calendar?:event", "/calendar/:event"],
  "/calendar?calendar",
  "/calendar/:event",
  "/chat?tab",
  "/chat/browse",
  "/chat/:id?call&message",
  "/chat/thread/:id?:channelId&message",
  "/calls?channelId",
  "/calls/:id",
  "/files?folder",
  "/files/trash",
  "/files/:id",
  "/files/folder/:id",
  "/projects",
  "/projects/portfolio",
  "/projects/time",
  "/projects/approvals?period",
  "/projects/review/:userId?day",
  "/projects/settings?:id",
  "/projects/resources?:projectId",
  "/projects/:id?view",
  "/projects/task/:id",
  "/library",
  "/library/tags",
  "/library/tags/:tag?name",
  "/notifications",
  "/search?query&domain",
  "/you",
  "/you/appearance",
  "/you/calls",
  "/you/notifications",
  "/you/organization",
  "/you/security",
  "/you/sessions",
  "/accept-invite?token",

  ["/auth/accept-invite?token", "/accept-invite?token"],
  ["/bookmarks", "/library"],
  ["/tags", "/library/tags"],
  ["/tags/:tag?name", "/library/tags/:tag?name"],
  ["/notes/tags", "/library/tags"],
  ["/files/tags", "/library/tags"],
  ["/library/graph", "/notes/graph"],
  ["/chat/drafts", "/chat"],
  ["/chat/threads", "/chat?tab=threads"],
  ["/chat/unreads", "/chat?tab=unread"],
  ["/portfolio", "/projects/portfolio"],
  ["/projects/task/:id/page", "/projects/task/:id"],
  ["/projects/:projectId/tasks/:id", "/projects/task/:id"],
  ["/projects/:id/settings", "/projects/settings?id"],
  ["/projects/time/review/:userId?day", "/projects/review/:userId?day"],
  ["/settings?:section", "/you/:section"],
  ["/settings", "/you"],
  ["/preferences", "/you"],

  // A form opens from its page alone. A link could fill it in, and on a start no page would be below it.
  ["/notes/edit?:noteId", "/notes/:noteId"],
  ["/notes/edit", "/notes"],
  ["/calendar/create", "/calendar"],
  ["/calendar/description?:eventId", "/calendar/:eventId"],
  ["/chat/create", "/chat"],
  ["/projects/create?:projectId", "/projects/:projectId"],
  ["/projects/create", "/projects"],
  ["/projects/task/create?:projectId", "/projects/:projectId"],
  ["/projects/task/create", "/projects"],
  ["/projects/task/description?:taskId", "/projects/task/:taskId"],
  ["/create-organization", "/you/organization"],
  ["/you/delete-account", "/you"],
];

type Values = Readonly<Record<string, string>>;

const partsOf = (path: string) => path.split("/").filter(Boolean);
const nameIn = (part: string) => (part.startsWith(":") ? part.slice(1) : part);

/** The value as it stands in an address, or null when it does not fit its name. */
function valueOf(name: string, value: string | null): string | null {
  return value && (SHAPES[name]?.test(value) ?? true) ? encodeURIComponent(value) : null;
}

/** What the names of an address stand for in a link, or null when the link is another address. */
function valuesIn(
  address: string,
  words: readonly string[],
  paramOf: (name: string) => string | null,
): Values | null {
  const [path, query] = address.split("?");
  const parts = partsOf(path);
  if (parts.length !== words.length) return null;
  const values: Record<string, string> = {};
  const take = (name: string, value: string | null, isNeeded: boolean) => {
    const taken = valueOf(name, value);
    if (taken) values[name] = taken;
    return !!taken || !isNeeded;
  };
  const fits = parts.every((part, i) =>
    part.startsWith(":") ? take(part.slice(1), words[i], true) : part === words[i],
  );
  const hasParams = (query?.split("&") ?? []).every((part) => {
    const name = nameIn(part);
    return take(name, paramOf(name), part !== name);
  });
  return fits && hasParams ? values : null;
}

function pageWith(page: string, values: Values): string {
  const [path, query] = page.split("?");
  const filled = path.replace(/:(\w+)/g, (_, name: string) => values[name]);
  const params = (query?.split("&") ?? []).flatMap((part) => {
    const name = nameIn(part);
    if (name.includes("=")) return [name];
    return values[name] ? [`${name}=${values[name]}`] : [];
  });
  return params.length > 0 ? `${filled}?${params.join("&")}` : filled;
}

function decoded(word: string): string {
  try {
    return decodeURIComponent(word);
  } catch {
    return word;
  }
}

/**
 * The page of the app for a link, or null when the phone has none. Takes `uniffy://` links and
 * links on the signed-in server's own origin, so what is copied on the web opens here, too.
 */
export function appPathForLink(link: string, serverOrigin: string): string | null {
  let url: URL;
  try {
    url = new URL(link, serverOrigin);
  } catch {
    return null;
  }

  const isOwnScheme = url.protocol === APP_SCHEME;
  if (!isOwnScheme && url.origin !== new URL(serverOrigin).origin) return null;
  // `uniffy://projects/1` parses with `projects` as the host.
  const words = partsOf(isOwnScheme ? `${url.host}${url.pathname}` : url.pathname).map(decoded);
  // The web app names a message behind the address of its conversation.
  const paramOf = (name: string) =>
    (name === "message" && url.hash.slice(1)) || url.searchParams.get(name);

  for (const entry of ADDRESSES) {
    const [address, page] = typeof entry === "string" ? [entry, entry] : entry;
    const values = valuesIn(address, words, paramOf);
    if (values) return pageWith(page, values);
  }
  return null;
}
