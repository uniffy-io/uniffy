import { createClient } from "@connectrpc/connect";
import { AuthService } from "@uniffy/proto/auth/v1/auth_pb";
import { MfaService } from "@uniffy/proto/auth/v1/mfa_pb";
import { OrganizationsService } from "@uniffy/proto/organizations/v1/organizations_pb";
import { SLOW_RPC_TIMEOUT_MS } from "@core/api/baseFetch";
import { publicTransport } from "@core/api/publicTransport";
import { transport } from "@core/api/transport";

const publicAuthClient = createClient(AuthService, publicTransport);
const publicMfaClient = createClient(MfaService, publicTransport);
const authClient = createClient(AuthService, transport);
const orgsClient = createClient(OrganizationsService, transport);

export const authApi = {
  login: (email: string, password: string) => publicAuthClient.login({ email, password }),

  register: (email: string, username: string, password: string, fullName?: string) =>
    publicAuthClient.register({ email, username, password, fullName }),

  /** `organizationId` wins over `organizationSlug`; omitting both keeps the session's last org. */
  refreshToken: (
    refreshToken: string,
    organization?: { organizationId?: string; organizationSlug?: string },
  ) => publicAuthClient.refreshToken({ refreshToken, ...organization }),

  verifyMfa: (challengeToken: string, code: string, method: string) =>
    publicMfaClient.verifyMfa({ challengeToken, code, method }),

  sendPasswordReset: (email: string) => publicAuthClient.sendPasswordReset({ email }),

  getInvitation: (token: string) => publicAuthClient.getInvitation({ token }),

  acceptInvitation: (token: string, username: string, password: string, fullName?: string) =>
    publicAuthClient.acceptInvitation({ token, username, password, fullName }),

  /** Cancels a scheduled account deletion with the token a refused sign-in returned. */
  restoreAccount: (
    restoreToken: string,
    secondFactor?: { code: string; method: "totp" | "recovery_code" },
  ) =>
    publicAuthClient.restoreAccount({
      restoreToken,
      ...(secondFactor
        ? { secondFactorCode: secondFactor.code, secondFactorMethod: secondFactor.method }
        : {}),
    }),

  getCurrentUser: () => authClient.getCurrentUser({}),

  logout: (refreshToken?: string) => authClient.logout({ refreshToken }).catch(() => {}),

  listMyOrganizations: () => orgsClient.listMyOrganizations({}),

  createOrganization: ({ name, slug }: { name: string; slug?: string }) =>
    orgsClient.createOrganization({ name, slug }),

  listMyInvitations: () => orgsClient.listMyInvitations({}),

  acceptMyInvitation: ({ invitationId }: { invitationId: string }) =>
    orgsClient.acceptMyInvitation({ lookup: { case: "invitationId", value: invitationId } }),

  declineMyInvitation: ({ invitationId }: { invitationId: string }) =>
    orgsClient.declineMyInvitation({ invitationId }),

  listSessions: () => authClient.listSessions({}),

  revokeSession: (sessionId: string) => authClient.revokeSession({ sessionId }),

  revokeOtherSessions: () => authClient.revokeOtherSessions({}, { timeoutMs: SLOW_RPC_TIMEOUT_MS }),

  getCacheKeySeed: () => authClient.getCacheKeySeed({}),

  rotateCacheKeySeed: () => authClient.rotateCacheKeySeed({}),
};
