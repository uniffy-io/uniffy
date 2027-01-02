/** Channel-wide broadcast mentions (@channel/@here) carried as broadcast URNs. */

import { referencesIn } from "@shared/mentions/pieces";

export const BROADCAST_URN_PREFIX = "urn:uniffy:broadcast:";

export type BroadcastKind = "channel" | "here";

export const BROADCAST_KINDS: readonly BroadcastKind[] = ["channel", "here"];

/** Client-side fallback while the org policy has not loaded; mirrors the backend default. */
export const DEFAULT_BROADCAST_CONFIRM_THRESHOLD = 25;

export function broadcastUrn(kind: BroadcastKind): string {
  return `${BROADCAST_URN_PREFIX}${kind}`;
}

export function isBroadcastUrn(urn: string): boolean {
  return urn.startsWith(BROADCAST_URN_PREFIX);
}

export function broadcastKindFromUrn(urn: string): BroadcastKind | null {
  if (!isBroadcastUrn(urn)) return null;
  const kind = urn.slice(BROADCAST_URN_PREFIX.length);
  return (BROADCAST_KINDS as readonly string[]).includes(kind) ? (kind as BroadcastKind) : null;
}

export function broadcastMentionsIn(canonical: string): BroadcastKind[] {
  const kinds = new Set<BroadcastKind>();
  for (const { urn } of referencesIn(canonical)) {
    const kind = broadcastKindFromUrn(urn);
    if (kind) kinds.add(kind);
  }
  return [...kinds];
}

/** Widest kind wins: @channel reaches the whole roster, @here only online members. */
export function effectiveBroadcastKind(kinds: BroadcastKind[]): BroadcastKind | null {
  if (kinds.length === 0) return null;
  return kinds.includes("channel") ? "channel" : "here";
}
