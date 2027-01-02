import React, { useEffect, useState } from "react";
import { StyleSheet, View } from "react-native";
import { useAuth } from "@core/providers/AuthContext";
import { AppText } from "@shared/components/AppText";
import { Avatar } from "@shared/components/Avatar";
import { useFills } from "@shared/components/surfaceLevel";
import { useTheme } from "@shared/hooks/useTheme";
import type { DocSession } from "@shared/realtime/docSession";
import type { RealtimeStatus } from "@shared/realtime/protocol";
import { SPACE } from "@theme/tokens";

type PeerIdentity = {
  key: string;
  name: string;
  avatarUrl: string | null;
};

type AwarenessUserPayload = {
  id?: string | null;
  name?: string;
  hasAvatar?: boolean;
};

const MAX_VISIBLE_PEERS = 3;
const AVATAR = 24;
const RING = 1.5;

/** Why the page does not follow the edits of others. */
const NOT_LIVE: Partial<Record<RealtimeStatus, string>> = {
  disconnected: "Offline",
  offline: "Offline",
  access_lost: "Access lost",
  token_revoked: "Session ended",
  upgrade_required: "Update needed",
};

function readPeers(session: DocSession, readerId: string | undefined): PeerIdentity[] {
  const peers: PeerIdentity[] = [];
  const seen = new Set<string>();
  for (const [clientId, state] of session.awareness.getStates()) {
    if (clientId === session.awareness.clientID) continue;
    const user = (state as { user?: AwarenessUserPayload }).user;
    // The reader can have the document open on another device as well.
    if (!user?.name || (user.id && user.id === readerId)) continue;
    // A refreshed peer's stale awareness entry lingers until the 30s GC;
    // dedupe by identity so one person never shows twice.
    const key = user.id ?? `client-${clientId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    peers.push({
      key,
      name: user.name,
      // Never render a wire-supplied URL: the awareness relay is blind, so a
      // hostile peer could point it anywhere and the Avatar fetch would ship
      // the viewer's asset credential there. Derive from the asserted id.
      avatarUrl: user.hasAvatar && user.id ? `/api/avatars/${user.id}/sm?_v=2` : null,
    });
  }
  return peers;
}

const samePeers = (a: readonly PeerIdentity[], b: readonly PeerIdentity[]) =>
  a.length === b.length &&
  a.every(({ key, name, avatarUrl }, i) => {
    const other = b[i];
    return key === other.key && name === other.name && avatarUrl === other.avatarUrl;
  });

/** Who else has the document open, each person once. */
export function usePeers(session: DocSession | null): PeerIdentity[] {
  const readerId = useAuth().user?.id;
  const [peers, setPeers] = useState<PeerIdentity[]>(() =>
    session ? readPeers(session, readerId) : [],
  );
  // Render-time reset on session swap so a new doc never shows the old doc's peers.
  const [prevSession, setPrevSession] = useState(session);
  if (prevSession !== session) {
    setPrevSession(session);
    setPeers(session ? readPeers(session, readerId) : []);
  }

  useEffect(() => {
    if (!session) return;
    // Every move of a cursor is a change as well, and the faces stay the same then.
    const update = () =>
      setPeers((before) => {
        const now = readPeers(session, readerId);
        return samePeers(before, now) ? before : now;
      });
    session.awareness.on("change", update);
    return () => {
      session.awareness.off("change", update);
    };
  }, [session, readerId]);

  return session ? peers : [];
}

/** "Bob" or "3 people", for a line that says who is here. */
export function peersLabel(peers: PeerIdentity[]): string | null {
  if (peers.length === 0) return null;
  return peers.length === 1 ? peers[0].name : `${peers.length} people`;
}

/** Faces of everyone else in the document. Says so when the page stopped following their edits. */
export function RealtimePresence({
  session,
  status,
}: {
  session: DocSession | null;
  status: RealtimeStatus;
}) {
  const T = useTheme();
  const fills = useFills();
  const peers = usePeers(session);

  const paused = session ? NOT_LIVE[status] : undefined;
  if (paused) {
    return (
      <View style={styles.row}>
        <View style={[styles.dot, { backgroundColor: T.orange }]} />
        <AppText variant="footnote" tone="secondary">
          {paused}
        </AppText>
      </View>
    );
  }

  const label = peersLabel(peers);
  if (!label) return null;

  return (
    <View style={styles.row} accessible accessibilityLabel={`${label} here now`}>
      {peers.slice(0, MAX_VISIBLE_PEERS).map((peer, i) => (
        <View
          key={peer.key}
          style={[styles.peer, { borderColor: fills.background }, i > 0 && styles.nextPeer]}
        >
          <Avatar name={peer.name} avatarUrl={peer.avatarUrl ?? undefined} size={AVATAR} />
        </View>
      ))}
      {peers.length > MAX_VISIBLE_PEERS ? (
        <AppText variant="footnote" tone="secondary" style={styles.more}>
          +{peers.length - MAX_VISIBLE_PEERS}
        </AppText>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: "row", alignItems: "center" },
  peer: { borderWidth: RING, borderRadius: AVATAR / 2 + RING },
  nextPeer: { marginLeft: -SPACE.sm },
  more: { marginLeft: SPACE.xs },
  dot: { width: 8, height: 8, borderRadius: 4, marginRight: 6 },
});
