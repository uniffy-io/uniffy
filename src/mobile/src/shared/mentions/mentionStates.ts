import type { UrnMetadata } from "@uniffy/proto/search/v1/search_pb";
import { urnTypeOf } from "@shared/lib/contentTypes";
import { mentionFields, resolvedMention } from "@shared/mentions/mentionState";
import type { AccessRequest, MentionState } from "@shared/mentions/mentionState";

/** The server takes this many references in one call. */
const BATCH = 100;
/** Rows that are drawn one after the other ask together. */
const GATHER_MS = 40;
/** What appears while a question is on its way waits for the answer, but not longer than this. */
const PATIENCE_MS = 1_000;
const RETRY_MS = [4_000, 15_000, 60_000];
/** The rights below an approved item reach the server one after the other. */
const APPROVAL_MS = [0, 400, 1_600, 4_600, 11_600];
/** Answers kept for mentions that are off screen. */
const KEPT = 2_000;
const DAY_OF_SERIES = "__occurrence__";

export type MentionServer = {
  /** The organization the credentials serve, null without one. */
  organizationId: () => string | null;
  isOnline: () => boolean;
  resolve: (organizationId: string, urns: string[]) => Promise<Record<string, UrnMetadata>>;
  requests: (organizationId: string, urns: string[]) => Promise<Map<string, AccessRequest>>;
};

/** Facts that only an answer has: the name of a person, and the call of an event. */
function leavesOpen(urn: string, known: MentionState, next: MentionState): boolean {
  return (
    urnTypeOf(urn) === "CALENDAR_EVENT" || known.assigneeIds?.join() !== next.assigneeIds?.join()
  );
}

function same(a: MentionState | undefined, b: MentionState): boolean {
  return a !== undefined && JSON.stringify(a) === JSON.stringify(b);
}

/**
 * What is known about every reference on screen. Mentions that appear together are asked about
 * together, an answer stays in memory, and a change wakes only the mentions of that one item.
 */
export function createMentionStates(server: MentionServer) {
  const states = new Map<string, MentionState>();
  const watchers = new Map<string, Set<() => void>>();
  /** Known, but something may have changed since. */
  const stale = new Set<string>();
  const wanted = new Set<string>();
  const asking = new Set<string>();
  /** Changed while the question was on its way, so the answer may be older than the change. */
  const askAgain = new Set<string>();
  /** Answers to questions of an earlier person or organization are dropped. */
  let session = 0;
  let underway = 0;
  let gathering: ReturnType<typeof setTimeout> | undefined;
  let retrying: ReturnType<typeof setTimeout> | undefined;
  let retries = 0;

  function wake(urn: string) {
    for (const listener of watchers.get(urn) ?? []) listener();
  }

  function put(urn: string, next: MentionState) {
    if (same(states.get(urn), next)) return;
    states.set(urn, next);
    if (states.size > KEPT) {
      for (const old of states.keys()) {
        if (states.size <= KEPT) break;
        if (!watchers.has(old)) forget(old);
      }
    }
    wake(urn);
  }

  function forget(urn: string) {
    states.delete(urn);
    stale.delete(urn);
  }

  function ask(urn: string) {
    if (asking.has(urn)) return;
    wanted.add(urn);
    gathering ??= setTimeout(askWanted, underway > 0 ? PATIENCE_MS : GATHER_MS);
  }

  function askWanted() {
    gathering = undefined;
    const organizationId = server.organizationId();
    if (!organizationId) return;
    // A mention that was scrolled past is not worth a question.
    const urns = [...wanted].filter((urn) => watchers.has(urn));
    wanted.clear();
    for (let i = 0; i < urns.length; i += BATCH) {
      void askServer(organizationId, urns.slice(i, i + BATCH));
    }
  }

  async function askServer(organizationId: string, urns: string[]) {
    const asked = session;
    underway += 1;
    for (const urn of urns) asking.add(urn);
    const resolved = await server.resolve(organizationId, urns).catch(() => null);
    if (asked !== session) return;
    underway -= 1;

    const closed: string[] = [];
    for (const urn of urns) {
      asking.delete(urn);
      const known = states.get(urn);
      const meta = resolved?.[urn];
      if (meta) {
        stale.delete(urn);
        const next = resolvedMention(meta);
        if (next.availability === "restricted") {
          put(urn, { ...next, request: known?.request });
          if (next.canRequestAccess) closed.push(urn);
        } else {
          put(urn, next);
        }
      } else if (known && known.availability !== "unavailable") {
        // No answer says nothing about the item, so the last one stands.
        stale.add(urn);
      } else if (server.isOnline()) {
        put(urn, { availability: "unavailable" });
      }
      if (askAgain.delete(urn)) ask(urn);
    }
    if (underway === 0 && wanted.size > 0) {
      clearTimeout(gathering);
      gathering = setTimeout(askWanted, GATHER_MS);
    }
    planRetry(!!resolved);
    if (closed.length > 0) await askRequests(organizationId, closed, asked);
  }

  async function askRequests(organizationId: string, urns: string[], asked: number) {
    const requests = await server.requests(organizationId, urns).catch(() => null);
    if (asked !== session || !requests) return;
    for (const urn of urns) {
      const known = states.get(urn);
      if (known?.availability !== "restricted") continue;
      put(urn, { ...known, request: requests.get(urn) });
    }
  }

  function unanswered(): string[] {
    return [...watchers.keys()].filter((urn) => {
      const known = states.get(urn);
      return !known || known.availability === "unavailable" || stale.has(urn);
    });
  }

  function planRetry(answered: boolean) {
    if (retrying) return;
    if (!server.isOnline() || unanswered().every((urn) => asking.has(urn) || wanted.has(urn))) {
      if (answered) retries = 0;
      return;
    }
    const delay = RETRY_MS[Math.min(retries, RETRY_MS.length - 1)];
    retries += 1;
    retrying = setTimeout(() => {
      retrying = undefined;
      for (const urn of unanswered()) ask(urn);
    }, delay);
  }

  function askAbout(urn: string) {
    if (asking.has(urn)) askAgain.add(urn);
    if (states.has(urn)) stale.add(urn);
    if (watchers.has(urn)) ask(urn);
  }

  /** The times of one day follow from the series, which only the server works out. */
  function askAboutDaysOf(urn: string) {
    if (urnTypeOf(urn) !== "CALENDAR_EVENT") return;
    const id = urn.slice(urn.lastIndexOf(":") + 1);
    for (const [other, state] of states) {
      if (!other.includes(DAY_OF_SERIES) || other === urn) continue;
      if (other.startsWith(urn + DAY_OF_SERIES) || state.dayEventId === id) askAbout(other);
    }
  }

  return {
    get: (urn: string): MentionState | undefined => states.get(urn),

    /** Keeps the state of one reference current while something shows it. */
    watch(urn: string, listener: () => void): () => void {
      const listeners = watchers.get(urn) ?? new Set();
      listeners.add(listener);
      watchers.set(urn, listeners);
      const known = states.get(urn);
      if (!known || known.availability === "unavailable" || stale.has(urn)) ask(urn);
      return () => {
        listeners.delete(listener);
        if (listeners.size === 0) watchers.delete(urn);
      };
    },

    /** Changes the server sent on the stream, for everybody who may see the item. */
    patch(urn: string, changes: Readonly<Record<string, string>>) {
      askAboutDaysOf(urn);
      const known = states.get(urn);
      if (asking.has(urn)) askAgain.add(urn);
      if (!known) return;
      if (changes["urn_status"] === "DELETED") put(urn, { availability: "deleted" });
      // Facts of an item that was closed or deleted mean that it is open again.
      else if (known.availability !== "available" || changes["availability"]) askAbout(urn);
      else {
        const next = { ...known, ...mentionFields(changes) };
        put(urn, next);
        if (leavesOpen(urn, known, next)) askAbout(urn);
      }
    },

    /** An answer to a request for access, or the request itself. */
    requested(urn: string, request: AccessRequest | undefined) {
      const known = states.get(urn);
      if (known?.availability === "restricted") put(urn, { ...known, request });
      if (request?.state !== "approved") return;
      const asked = session;
      for (const delay of APPROVAL_MS) {
        setTimeout(() => {
          if (asked === session && states.get(urn)?.availability === "restricted") askAbout(urn);
        }, delay);
      }
    },

    askAbout,

    /** Events may be lost, or rights have moved. Asks again about what is on screen. */
    refresh() {
      retries = 0;
      for (const urn of states.keys()) stale.add(urn);
      for (const urn of watchers.keys()) askAbout(urn);
    },

    /** Another person or organization. Nothing of the one before stays. */
    reset() {
      session += 1;
      underway = 0;
      clearTimeout(gathering);
      clearTimeout(retrying);
      gathering = undefined;
      retrying = undefined;
      retries = 0;
      const known = [...states.keys()];
      for (const set of [states, stale, wanted, asking, askAgain]) set.clear();
      for (const urn of known) wake(urn);
      for (const urn of watchers.keys()) ask(urn);
    },
  };
}
