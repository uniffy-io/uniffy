import { useCallback, useMemo, useSyncExternalStore } from "react";
import { AppState } from "react-native";
import { onlineManager } from "@tanstack/react-query";
import { addOnlineListener } from "@core/api/connectivity";
import { getAccessToken } from "@core/auth/auth";
import { getTokenOrganizationId } from "@core/auth/jwt";
import { onAuthBoundary } from "@core/auth/sessionEvents";
import { urnTypeOf } from "@shared/lib/contentTypes";
import { resolveUrns } from "@shared/mentions/mentionApi";
import { accessRequest } from "@shared/mentions/mentionState";
import type { MentionState } from "@shared/mentions/mentionState";
import { createMentionStates } from "@shared/mentions/mentionStates";
import { lookedUpUrns, quotedWords, withLiveNames } from "@shared/mentions/mentionText";
import { permissionsApi } from "@shared/permissions/permissionsApi";

export const mentionStates = createMentionStates({
  organizationId: () => {
    const token = getAccessToken();
    return token && getTokenOrganizationId(token);
  },
  isOnline: () => onlineManager.isOnline(),
  resolve: async (organizationId, urns) => (await resolveUrns({ organizationId, urns })).resolved,
  requests: async (organizationId, urns) => {
    const { statuses } = await permissionsApi.getMyAccessRequestStatuses({
      organizationId,
      requestedUrns: urns,
    });
    return new Map(
      statuses.flatMap(({ requestedUrn, state, canRequestAgainAt }) => {
        const request = accessRequest(state, canRequestAgainAt);
        return request ? [[requestedUrn, request] as const] : [];
      }),
    );
  },
});

onAuthBoundary(() => mentionStates.reset());
addOnlineListener((online) => {
  if (online) mentionStates.refresh();
});
// The stream can have been silent while the app was in the background.
let wasAway = false;
AppState.addEventListener("change", (state) => {
  if (state === "background") wasAway = true;
  if (state !== "active" || !wasAway) return;
  wasAway = false;
  mentionStates.refresh();
});

/** What the server says about one reference. Undefined until it has answered. */
export function useMentionState(urn: string): MentionState | undefined {
  const known = urnTypeOf(urn) !== null;
  const watch = useCallback(
    (listener: () => void) => (known ? mentionStates.watch(urn, listener) : () => {}),
    [known, urn],
  );
  return useSyncExternalStore(watch, () => mentionStates.get(urn));
}

function useWatch(urns: readonly string[]) {
  return useCallback(
    (listener: () => void) => {
      const stops = urns.map((urn) => mentionStates.watch(urn, listener));
      return () => {
        for (const stop of stops) stop();
      };
    },
    [urns],
  );
}

/**
 * Gives a text back with the names its mentions have now, for lists and previews. `texts` are the
 * ones on screen. Only a name that changed draws the component again.
 */
export function useLiveNames(texts: readonly (string | undefined)[]): (text: string) => string {
  const joined = texts.join("\n");
  const urns = useMemo(() => lookedUpUrns(joined), [joined]);
  const live = useSyncExternalStore(useWatch(urns), () =>
    urns.length > 0 ? withLiveNames(joined, mentionStates.get) : joined,
  );
  return useCallback(
    (text: string) => (live === joined ? text : withLiveNames(text, mentionStates.get)),
    [live, joined],
  );
}

/** One text with the names its mentions have now. */
export function useLiveText(text: string): string {
  return useLiveNames([text])(text);
}

/** Words that are quoted outside of their text, with the names their reader may see. */
export function useQuote(text: string): string {
  const urns = useMemo(() => lookedUpUrns(text), [text]);
  return useSyncExternalStore(useWatch(urns), () => quotedWords(text, mentionStates.get));
}

/** The live names for something that happens once, such as copying a message. */
export function liveText(text: string): string {
  return withLiveNames(text, mentionStates.get);
}
