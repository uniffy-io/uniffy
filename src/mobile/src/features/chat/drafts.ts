import { timestampMs } from "@bufbuild/protobuf/wkt";
import { MutationObserver, mutationOptions, type QueryClient } from "@tanstack/react-query";
import { chatApi } from "@features/chat/chatApi";
import { draftKey, type SerializedDraft } from "@features/chat/chatSerializer";
import { isSendWaiting } from "@features/chat/pendingSends";

export type DraftPlace = { channelId: string; rootMessageId?: string };
type Drafts = Record<string, SerializedDraft>;

const WRITES = ["chat", "writeDraft"];
// Drafts reach the server in the order they were written, also after a time without a network.
const IN_ORDER = {
  mutationKey: WRITES,
  scope: { id: WRITES.join(".") },
  networkMode: "online",
} as const;

export function draftsKey(orgId: string | null) {
  return ["chat", "drafts", orgId];
}

export function upsertDraftInCache(
  client: QueryClient,
  orgId: string | null,
  draft: SerializedDraft,
) {
  client.setQueryData<Drafts>(draftsKey(orgId), (old) => ({
    ...old,
    [draftKey(draft.channelId, draft.rootMessageId)]: draft,
  }));
}

export function removeDraftFromCache(client: QueryClient, orgId: string | null, key: string) {
  client.setQueryData<Drafts>(draftsKey(orgId), (old) => {
    if (!old || !(key in old)) return old;
    const next = { ...old };
    delete next[key];
    return next;
  });
}

/** A write that fails stays silent: the text is on screen, and the next pause in typing writes it. */
export function saveDraftOptions(client: QueryClient, orgId: string | null) {
  return mutationOptions({
    ...IN_ORDER,
    mutationFn: (draft: DraftPlace & { content: string }) =>
      chatApi.saveDraft({ organizationId: orgId!, ...draft }),
    onMutate: ({ channelId, rootMessageId, content }) => {
      upsertDraftInCache(client, orgId, {
        channelId,
        rootMessageId: rootMessageId ?? null,
        content,
        updatedAtMs: Date.now(),
      });
    },
    // The server's clock decides later whether a draft was taken away before or after it.
    onSuccess: ({ draft: saved }, { channelId, rootMessageId, content }) => {
      const key = draftKey(channelId, rootMessageId);
      const held = client.getQueryData<Drafts>(draftsKey(orgId))?.[key];
      if (saved?.updatedAt && held?.content === content)
        upsertDraftInCache(client, orgId, { ...held, updatedAtMs: timestampMs(saved.updatedAt) });
    },
  });
}

export function deleteDraftOptions(client: QueryClient, orgId: string | null) {
  return mutationOptions({
    ...IN_ORDER,
    mutationFn: (place: DraftPlace) => chatApi.deleteDraft({ organizationId: orgId!, ...place }),
    onMutate: ({ channelId, rootMessageId }) =>
      removeDraftFromCache(client, orgId, draftKey(channelId, rootMessageId)),
  });
}

/**
 * Whether this phone knows better than the server what stands in a field. A message takes the draft
 * of its place with it when it arrives, also one that was written after it.
 */
function isOurs(client: QueryClient, orgId: string, key: string): boolean {
  return (
    isSendWaiting(orgId, key) ||
    client.isMutating({
      mutationKey: WRITES,
      predicate: ({ state }) => {
        const { channelId, rootMessageId } = state.variables as DraftPlace;
        return draftKey(channelId, rootMessageId) === key;
      },
    }) > 0
  );
}

/** A message that arrived took the draft, no matter which of the person's devices sent it. */
export function draftTakenByMessage(
  client: QueryClient,
  orgId: string,
  key: string,
  takenAtMs: number,
): void {
  const held = client.getQueryData<Drafts>(draftsKey(orgId))?.[key];
  if (held && (isOurs(client, orgId, key) || held.updatedAtMs > takenAtMs)) return;
  removeDraftFromCache(client, orgId, key);
}

/** Saves what was written since the message, once that has arrived and taken the draft. */
export function saveDraftAgain(client: QueryClient, orgId: string, place: DraftPlace): void {
  const held = client.getQueryData<Drafts>(draftsKey(orgId))?.[
    draftKey(place.channelId, place.rootMessageId)
  ];
  if (!held) return;
  void new MutationObserver(client, saveDraftOptions(client, orgId))
    .mutate({ ...place, content: held.content })
    .catch(() => {});
}

/** The answer of the server, with what this phone wrote while it was asked. */
export function withOwnDrafts(
  client: QueryClient,
  orgId: string,
  before: Drafts | undefined,
  answer: Drafts,
): Drafts {
  const now = client.getQueryData<Drafts>(draftsKey(orgId));
  const drafts = { ...answer };
  for (const key of new Set([...Object.keys({ ...before, ...now }), ...Object.keys(answer)])) {
    if (now?.[key] === before?.[key] && !isOurs(client, orgId, key)) continue;
    if (now?.[key]) drafts[key] = now[key];
    else delete drafts[key];
  }
  return drafts;
}
