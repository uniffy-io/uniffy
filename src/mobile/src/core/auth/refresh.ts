import { Code, ConnectError, createClient } from "@connectrpc/connect";
import { AuthService } from "@uniffy/proto/auth/v1/auth_pb";
import type { RefreshTokenResponse } from "@uniffy/proto/auth/v1/auth_pb";
import { publicTransport } from "@core/api/publicTransport";
import {
  clearAuthStorage,
  clearStoredOrgId,
  getRefreshToken,
  getStoredOrgId,
  getStoredOrgSlug,
  setAccessToken,
  setAssetCookie,
  setRefreshToken,
  setStoredOrgId,
} from "@core/auth/auth";
import { emitOrganizationLost, emitSessionExpired } from "@core/auth/sessionEvents";
import { isCurrentSession, sessionGeneration } from "@core/auth/sessionScope";

const client = createClient(AuthService, publicTransport);

let lockTail: Promise<unknown> = Promise.resolve();
let inFlight: Promise<RefreshTokenResponse | null> | null = null;
let membershipCheckedFor: string | null = null;

// The server rotates the refresh token on every call, so each call that spends it waits for the
// previous one. Two calls racing one token leave storage holding whichever rotation landed last,
// and replaying that token after the grace window revokes every session. A task must not await
// refreshSession, which would queue behind the task itself.
export function withRefreshLock<T>(task: () => Promise<T>): Promise<T> {
  const run = lockTail.then(task);
  lockTail = run.catch(() => undefined);
  return run;
}

// Single-flight: concurrent 401s and proactive expiry checks share one round-trip.
export function refreshSession(): Promise<RefreshTokenResponse | null> {
  if (!inFlight) {
    inFlight = withRefreshLock(doRefresh).finally(() => {
      inFlight = null;
    });
  }
  return inFlight;
}

/**
 * One removal reaches the app as many refusals: every RPC in flight and the realtime close.
 * They share one refresh per refused access token, and that refresh tells whether the grant is
 * gone. A refusal of the refreshed token refreshes once more.
 */
export function refreshAfterMembershipDenial(
  deniedToken: string,
): Promise<RefreshTokenResponse | null> {
  if (deniedToken === membershipCheckedFor) return inFlight ?? Promise.resolve(null);
  membershipCheckedFor = deniedToken;
  return refreshSession();
}

export function isAuthRejection(err: unknown): boolean {
  return (
    err instanceof ConnectError &&
    (err.code === Code.Unauthenticated || err.code === Code.PermissionDenied)
  );
}

async function doRefresh(): Promise<RefreshTokenResponse | null> {
  const session = sessionGeneration();
  const refreshToken = await getRefreshToken();
  if (!refreshToken) return null;
  const [storedOrgId, storedOrgSlug] = await Promise.all([getStoredOrgId(), getStoredOrgSlug()]);

  try {
    // Naming the org keeps this device in it: without one the server falls back to the
    // session's last org, which a refused switch clears. The id survives a slug rename and wins
    // over the slug, which only a server that predates ids reads.
    const response = await client.refreshToken({
      refreshToken,
      organizationId: storedOrgId || undefined,
      organizationSlug: storedOrgSlug || undefined,
    });
    // Signed out, or signed in as someone else, while the answer was on its way.
    if (!isCurrentSession(session)) return null;
    setAccessToken(response.accessToken);
    setAssetCookie(response.assetCookie);
    // The grant is gone (membership removed, org suspended or deleted) but the session is not.
    const organizationLost = !response.organizationId && !!storedOrgId;
    // All in one go, so a sign-out finds nothing that is written after it cleared the storage.
    await Promise.all([
      setRefreshToken(response.refreshToken),
      response.organizationId
        ? setStoredOrgId(response.organizationId, response.organizationSlug)
        : organizationLost && clearStoredOrgId(),
    ]);
    if (organizationLost && isCurrentSession(session)) emitOrganizationLost();
    return response;
  } catch (err) {
    // Only a definitive rejection ends the session; a network blip while
    // offline must not log the user out.
    if (isAuthRejection(err)) {
      if (!isCurrentSession(session)) return null;
      await clearAuthStorage();
      emitSessionExpired();
      return null;
    }
    throw err;
  }
}
