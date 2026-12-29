import { createAsyncThunk, type ThunkAction, type UnknownAction } from "@reduxjs/toolkit";
import { createClient } from "@connectrpc/connect";
import { timestampDate } from "@bufbuild/protobuf/wkt";
import { AuthService, type AuthResult } from "@uniffy/proto/auth/v1/auth_pb";
import type { AppDispatch, RootState } from "@/app/store";
import {
  clearMemoryAccessToken,
  syncStorageEncryption,
  publicUnaryTransport,
  setMemoryAccessToken,
  unaryTransport,
} from "@/config/api";
import { setAccentColor, setFontFamily } from "@/config/theme/themeSlice";
import { authApi } from "@/features/auth/api/authApi";
import { organizationsApi } from "@/features/auth/api/organizationsApi";
import { setCredentials } from "@/features/auth/store/authSlice";
import {
  clearLastOrganizationSlug,
  readLastOrganization,
  writeLastOrganization,
} from "@/features/auth/store/lastOrganizationStorage";
import {
  organizationsLoaded,
  summarizeOrganization,
  type OrganizationSummary,
} from "@/features/auth/store/organizationsSlice";
import { dropLeftOrganizations } from "@/features/auth/store/organizationsThunks";
import { clearAccountDeletionNotice } from "@/features/auth/utils/accountDeletionNotice";

/** The token set that login, MFA, enrollment, registration and invitations all return. */
export interface SignInResult {
  accessToken: string;
  refreshToken: string;
  organizationId?: string;
  organizationSlug?: string;
  organizationRole?: string;
  sessionId?: string;
  domainAdminDomains?: number[];
}

export interface SignInCompletion {
  organizationId: string | null;
}

type AuthResultFields = Pick<
  AuthResult,
  | "accessToken"
  | "refreshToken"
  | "organizationId"
  | "organizationSlug"
  | "organizationRole"
  | "sessionId"
  | "domainAdminDomains"
>;

export function signInResultFrom(result: AuthResultFields): SignInResult {
  return {
    accessToken: result.accessToken,
    refreshToken: result.refreshToken,
    organizationId: result.organizationId,
    organizationSlug: result.organizationSlug,
    organizationRole: result.organizationRole,
    sessionId: result.sessionId,
    domainAdminDomains: Array.from(result.domainAdminDomains),
  };
}

const thunk = createAsyncThunk.withTypes<{
  state: RootState;
  dispatch: AppDispatch;
  rejectValue: string;
}>();

async function fetchSignedInUser(accessToken: string) {
  const client = createClient(AuthService, unaryTransport);
  const response = await client.getCurrentUser(
    {},
    { headers: { Authorization: `Bearer ${accessToken}` } },
  );
  return {
    id: response.id,
    email: response.email,
    username: response.username,
    fullName: response.fullName,
    isActive: response.isActive,
    isSystemAdmin: response.isSystemAdmin,
    emailVerified: response.emailVerified,
    accentColor: response.accentColor,
    fontFamily: response.fontFamily,
    avatarUrl: response.avatarUrl,
    hasAvatar: response.hasAvatar,
    pronouns: response.pronouns,
  };
}

/** Mints the only organization or the remembered one; any other case leaves the choice to the welcome page. */
async function chooseOrganization(
  result: SignInResult,
  userId: string,
  dispatch: AppDispatch,
): Promise<SignInResult> {
  let organizations: OrganizationSummary[];
  let canCreateOrganization: boolean;
  const askedAt = Date.now();
  try {
    const response = await organizationsApi.listMyOrganizations();
    organizations = response.organizations.map(summarizeOrganization);
    canCreateOrganization = response.canCreateOrganization;
  } catch {
    // The welcome page loads the list on its own, so a failed list only skips the automatic choice.
    return result;
  }
  dispatch(organizationsLoaded(organizations, canCreateOrganization));
  dropLeftOrganizations(dispatch, userId, organizations, askedAt);

  // The id survives a slug rename; a record without one matches by slug and gains the id here.
  const last = readLastOrganization(userId);
  const remembered = last
    ? organizations.find((organization) =>
        last.id ? organization.id === last.id : organization.slug === last.slug,
      )
    : undefined;
  if (last && !remembered) clearLastOrganizationSlug(userId);
  if (last && remembered && (last.id !== remembered.id || last.slug !== remembered.slug)) {
    writeLastOrganization(userId, { id: remembered.id, slug: remembered.slug });
  }
  const candidate = organizations.length === 1 ? organizations[0] : remembered;
  if (!candidate || candidate.suspended) return result;

  const client = createClient(AuthService, publicUnaryTransport);
  const minted = await client.refreshToken({
    refreshToken: result.refreshToken,
    organizationId: candidate.id,
    organizationSlug: candidate.slug,
  });
  // The membership ended between the list and the mint; the rotated token still signs in org-less.
  if (!minted.organizationId) clearLastOrganizationSlug(userId);
  return {
    accessToken: minted.accessToken,
    refreshToken: minted.refreshToken,
    organizationId: minted.organizationId,
    organizationSlug: minted.organizationId ? minted.organizationSlug || candidate.slug : undefined,
    organizationRole: minted.organizationRole,
    sessionId: minted.sessionId || result.sessionId,
    domainAdminDomains: Array.from(minted.domainAdminDomains),
  };
}

/**
 * Picks the organization before the credentials land, so the welcome page only shows when the user
 * has to choose. Resolves with a null organization when the welcome page is next.
 */
export const completeSignIn = thunk<SignInCompletion, SignInResult>(
  "auth/completeSignIn",
  async (result, { dispatch, rejectWithValue }) => {
    try {
      setMemoryAccessToken(result.accessToken);
      const user = await fetchSignedInUser(result.accessToken);
      if (user.accentColor) dispatch(setAccentColor(user.accentColor));
      if (user.fontFamily) dispatch(setFontFamily(user.fontFamily));

      const credentials = result.organizationId
        ? result
        : await chooseOrganization(result, user.id, dispatch);
      setMemoryAccessToken(credentials.accessToken);
      dispatch(
        setCredentials({
          user,
          accessToken: credentials.accessToken,
          refreshToken: credentials.refreshToken,
          organizationId: credentials.organizationId,
          organizationSlug: credentials.organizationSlug,
          organizationRole: credentials.organizationRole,
          sessionId: credentials.sessionId,
          domainAdminDomains: credentials.domainAdminDomains,
        }),
      );
      if (credentials.organizationId && credentials.organizationSlug) {
        writeLastOrganization(user.id, {
          id: credentials.organizationId,
          slug: credentials.organizationSlug,
        });
      }

      clearAccountDeletionNotice();

      void syncStorageEncryption(user.id);
      return { organizationId: credentials.organizationId || null };
    } catch (error) {
      clearMemoryAccessToken();
      return rejectWithValue(error instanceof Error ? error.message : "Sign in failed");
    }
  },
);

/** Where a password sign-in stands once the server has answered. */
export type PasswordSignInOutcome =
  | { kind: "signed-in" }
  | { kind: "mfa"; challengeToken: string }
  | { kind: "enrollment"; enrollmentToken: string }
  /** The password was right, but the account is locked awaiting erasure; no session exists. */
  | {
      kind: "pending-deletion";
      restoreToken: string;
      scheduledFor: string | null;
      /** The account has two factor authentication on, so restoring it asks for a code. */
      secondFactorRequired: boolean;
      /** A paid plan ended with the request, and restoring the account does not bring it back. */
      paidPlanEnded: boolean;
    };

export interface RestoreSecondFactor {
  code: string;
  method: "totp" | "recovery_code";
}

/** Each rejects with what the server answered and no toast of its own, so the form places the message. */
type SignInAction<T> = ThunkAction<Promise<T>, RootState, undefined, UnknownAction>;

export function signInWithPassword(credentials: {
  email: string;
  password: string;
}): SignInAction<PasswordSignInOutcome> {
  return async (dispatch) => {
    const { result } = await authApi.login(credentials);
    switch (result.case) {
      case "authResult":
        await dispatch(completeSignIn(signInResultFrom(result.value))).unwrap();
        return { kind: "signed-in" };
      case "mfaChallenge":
        return { kind: "mfa", challengeToken: result.value.challengeToken };
      case "enrollmentRequired":
        return { kind: "enrollment", enrollmentToken: result.value.enrollmentToken };
      case "pendingDeletion": {
        const { restoreToken, scheduledFor, secondFactorRequired, paidPlanEnded } = result.value;
        return {
          kind: "pending-deletion",
          restoreToken,
          scheduledFor: scheduledFor ? timestampDate(scheduledFor).toISOString() : null,
          secondFactorRequired,
          paidPlanEnded,
        };
      }
      default:
        throw new Error("Unexpected login response. Please try again.");
    }
  };
}

/** Reactivates the account only; the caller signs in again, so MFA and enrollment still apply. */
export function restoreAccount(
  restoreToken: string,
  secondFactor?: RestoreSecondFactor,
): SignInAction<void> {
  return async () => {
    await authApi.restoreAccount({
      restoreToken,
      ...(secondFactor
        ? { secondFactorCode: secondFactor.code, secondFactorMethod: secondFactor.method }
        : {}),
    });
    clearAccountDeletionNotice();
  };
}
