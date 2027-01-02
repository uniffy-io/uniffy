import React, {
  createContext,
  use,
  useCallback,
  useEffect,
  useReducer,
  useRef,
  useState,
} from "react";
import { AppState } from "react-native";
import { Image } from "expo-image";
import type { GetCurrentUserResponse } from "@uniffy/proto/auth/v1/auth_pb";
import { addOnlineListener } from "@core/api/connectivity";
import { askUntilAnswered, type PatientQuestion } from "@core/auth/askUntilAnswered";
import type { CurrentUser } from "@core/types";
import { queryClient } from "@core/api/queryClient";
import {
  getAccessToken,
  setAccessToken,
  setAssetCookie,
  setRefreshToken,
  getRefreshToken,
  setStoredOrgId,
  getStoredOrgId,
  clearStoredOrgId,
  clearAuthStorage,
} from "@core/auth/auth";
import { authApi } from "@core/auth/authApi";
import { getTokenUserId, isTokenExpiring } from "@core/auth/jwt";
import { toLoginOutcome, type LoginOutcome } from "@core/auth/loginOutcome";
import { onlyOrganization } from "@core/auth/onlyOrganization";
import { isAuthRejection, refreshSession, withRefreshLock } from "@core/auth/refresh";
import {
  onSessionExpired,
  onOrganizationLost,
  clearUserSessionData,
  dropOrganizationData,
  emitAuthBoundary,
  findUnsyncedEdits,
  type UnsyncedEdits,
  settleDeviceWrites,
} from "@core/auth/sessionEvents";
import { resetSessionScope } from "@core/auth/sessionScope";
import { clearSignInNotice, readSignInNotice, storeSignInNotice } from "@core/auth/signInNotice";
import {
  discardSeedTags,
  forgetStorageKeys,
  openStorageSeed,
  syncStorageSeeds,
} from "@core/auth/storageKey";
import {
  getServerUrl,
  hasStoredServerUrl,
  hydrateServerUrl,
  setServerUrl,
} from "@core/config/serverUrl";
import { deleteTemporaryFiles } from "@core/storage/temporaryFiles";

type AuthTokens = {
  accessToken: string;
  refreshToken: string;
  organizationId?: string;
  organizationSlug?: string;
  organizationRole?: string;
  domainAdminDomains?: readonly number[];
  assetCookie?: string;
};

interface AuthState {
  user: CurrentUser | null;
  organizationId: string | null;
  organizationRole: string | null;
  /** `common.v1.DomainType` values the user is a domain admin for. */
  domainAdminDomains: number[];
  isAuthenticated: boolean;
  isRehydrating: boolean;
  /** A stored session waits for the server longer than a start usually takes. */
  serverSilent: boolean;
}

type AuthAction =
  | {
      type: "SET_AUTHENTICATED";
      user: CurrentUser;
      organizationId: string | null;
      organizationRole: string | null;
      domainAdminDomains: number[];
    }
  | {
      type: "SET_ORGANIZATION";
      organizationId: string | null;
      organizationRole: string | null;
      domainAdminDomains: number[];
    }
  | { type: "NO_SESSION" }
  | { type: "SERVER_SILENT" }
  | { type: "LOGOUT" };

function authReducer(state: AuthState, action: AuthAction): AuthState {
  switch (action.type) {
    case "SET_AUTHENTICATED":
      return {
        ...state,
        user: action.user,
        organizationId: action.organizationId,
        organizationRole: action.organizationRole,
        domainAdminDomains: action.domainAdminDomains,
        isAuthenticated: true,
        isRehydrating: false,
        serverSilent: false,
      };
    case "SET_ORGANIZATION":
      // No org means no role in one: a lost grant takes its admin powers with it.
      return {
        ...state,
        organizationId: action.organizationId,
        organizationRole: action.organizationId ? action.organizationRole : null,
        domainAdminDomains: action.organizationId ? action.domainAdminDomains : [],
      };
    case "NO_SESSION":
      return { ...state, isRehydrating: false };
    case "SERVER_SILENT":
      return { ...state, serverSilent: state.isRehydrating };
    case "LOGOUT":
      return {
        user: null,
        organizationId: null,
        organizationRole: null,
        domainAdminDomains: [],
        isAuthenticated: false,
        isRehydrating: false,
        serverSilent: false,
      };
    default:
      return state;
  }
}

function toCurrentUser(response: GetCurrentUserResponse): CurrentUser {
  return {
    id: response.id,
    email: response.email,
    username: response.username,
    fullName: response.fullName ?? "",
    avatarUrl: response.avatarUrl ?? "",
    accentColor: response.accentColor ?? "",
    fontFamily: response.fontFamily ?? "",
    isActive: response.isActive,
    isSystemAdmin: response.isSystemAdmin,
    emailVerified: response.emailVerified,
  };
}

export type LoginResult = { status: "ok" } | Exclude<LoginOutcome, { status: "session" }>;

/** `unsynced` says what only this device holds. Nothing in it means
 * the check failed and could not tell. */
export type LogoutResult = { status: "signed_out" } | { status: "unsynced"; edits: UnsyncedEdits };

interface AuthContextValue extends AuthState {
  login: (email: string, password: string) => Promise<LoginResult>;
  verifyMfa: (challengeToken: string, code: string, method: string) => Promise<void>;
  register: (email: string, username: string, password: string, fullName?: string) => Promise<void>;
  acceptInvitation: (
    token: string,
    username: string,
    password: string,
    fullName?: string,
  ) => Promise<LoginResult>;
  beginForcedEnrollment: (enrollmentToken: string) => void;
  completeEnrollment: (tokens: AuthTokens) => Promise<void>;
  /** Asks for the organization by id when the caller knows it, since a slug can be renamed. */
  selectOrganization: (slug: string, organizationId?: string) => Promise<void>;
  /** Asks a silent server at once. Resolves with the end of that attempt. */
  askServerAgain: () => Promise<void>;
  /** Resolves `unsynced` without signing out while edits only this device holds would be
   * deleted; callers confirm and retry with `discardUnsynced`. */
  logout: (options?: { discardUnsynced?: boolean }) => Promise<LogoutResult>;
  holdNavigation: boolean;
  setHoldNavigation: (v: boolean) => void;
  loginSplashVisible: boolean;
  setLoginSplashVisible: (v: boolean) => void;
  /** Shown on the sign-in screen once the session ended for a reason the person should read. */
  signInNotice: string | null;
  /** A notice given `until` is also stored, so it still shows after the app restarts. */
  setSignInNotice: (notice: string | null, options?: { until?: Date }) => void;
}

const AuthContext = createContext<AuthContextValue | null>(null);

/**
 * The session the open screens were opened in. A context of its own: React renders every reader of
 * a context again when an outer provider changes, even below an inner one that did not.
 */
const ScreensAuthContext = createContext<AuthContextValue | null>(null);
export const ScreensAuthProvider = ScreensAuthContext.Provider;

// Longer than a slow start usually takes.
const SERVER_ANSWER_MS = 5_000;
// A server that did not answer so far gets no more time than this to end the session.
const SILENT_SIGN_OUT_MS = 3_000;
/** Time for the editors on screen to unmount and store their last keystrokes. */
const EDITOR_CLOSE_MS = 500;

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

// Wiping caches on every auth boundary keeps one user's content (query data,
// decoded images and downloaded files on disk) from surviving into another session on the device.
function clearSessionCaches(): void {
  resetSessionScope();
  queryClient.clear();
  void Image.clearMemoryCache();
  void Image.clearDiskCache();
  deleteTemporaryFiles();
}

/** A person with one organization goes straight into it. */
async function inOnlyOrganization(tokens: AuthTokens): Promise<AuthTokens> {
  if (tokens.organizationId) return tokens;
  const only = await authApi.listMyOrganizations().then(onlyOrganization, () => null);
  if (!only) return tokens;
  return authApi.refreshToken(tokens.refreshToken, {
    organizationId: only.id,
    organizationSlug: only.slug,
  });
}

async function handleAuthResponse(
  answer: AuthTokens,
  dispatch: React.Dispatch<AuthAction>,
): Promise<void> {
  clearSessionCaches();
  setAccessToken(answer.accessToken);
  const response = await inOnlyOrganization(answer);
  setAccessToken(response.accessToken);
  setAssetCookie(response.assetCookie ?? null);
  // The token belongs to this server, so the address is stored with it.
  await setServerUrl(getServerUrl());
  await setRefreshToken(response.refreshToken);

  if (response.organizationId) {
    await setStoredOrgId(response.organizationId, response.organizationSlug);
  } else {
    await clearStoredOrgId();
  }
  emitAuthBoundary(response.organizationId || null);

  const user = await authApi.getCurrentUser();

  dispatch({
    type: "SET_AUTHENTICATED",
    user: toCurrentUser(user),
    organizationId: response.organizationId ?? null,
    organizationRole: response.organizationRole ?? null,
    domainAdminDomains: [...(response.domainAdminDomains ?? [])],
  });
}

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [holdNavigation, setHoldNavigation] = useState(false);
  const [loginSplashVisible, setLoginSplashVisible] = useState(false);
  const [signInNotice, setSignInNoticeState] = useState<string | null>(null);
  const setSignInNotice = useCallback((notice: string | null, options?: { until?: Date }) => {
    setSignInNoticeState(notice);
    if (notice && options?.until) void storeSignInNotice(notice, options.until);
    else void clearSignInNotice();
  }, []);

  useEffect(() => {
    let cancelled = false;
    void readSignInNotice().then((stored) => {
      if (!cancelled && stored) setSignInNoticeState((current) => current ?? stored);
    });
    return () => {
      cancelled = true;
    };
  }, []);
  const [state, dispatch] = useReducer(authReducer, {
    user: null,
    organizationId: null,
    organizationRole: null,
    domainAdminDomains: [],
    isAuthenticated: false,
    isRehydrating: true,
    serverSilent: false,
  });

  const restoring = useRef<PatientQuestion | null>(null);
  // Restores the stored session. Without an answer it is still valid, so this asks until there is one
  // instead of dropping the person on the sign-in screen.
  useEffect(() => {
    let over = false;

    /** True once it is known who is signed in. */
    async function restore(): Promise<boolean> {
      try {
        // Load the persisted server before any request so refreshSession and
        // the first queries hit the deployment the user last signed in to.
        await hydrateServerUrl();
        // iOS keeps the keychain when the app is removed. A token found there without the
        // address of its server must not go to the default one.
        if (!(await hasStoredServerUrl())) await clearAuthStorage();

        const heldOrganizationId = await getStoredOrgId();
        if (!(await getRefreshToken())) {
          if (!over) dispatch({ type: "NO_SESSION" });
          return true;
        }

        const response = await refreshSession();
        if (over) return true;
        if (!response) {
          dispatch({ type: "LOGOUT" });
          return true;
        }

        // The server's answer is the org this device is in. refreshSession already stored it,
        // or dropped a stored org the server no longer grants.
        const orgId = response.organizationId || null;
        const user = await authApi.getCurrentUser();
        if (over) return true;

        if (heldOrganizationId && !orgId) void dropOrganizationData(user.id, heldOrganizationId);
        dispatch({
          type: "SET_AUTHENTICATED",
          user: toCurrentUser(user),
          organizationId: orgId,
          organizationRole: response.organizationRole || null,
          domainAdminDomains: [...response.domainAdminDomains],
        });
        return true;
      } catch (err) {
        if (over) return true;
        if (!isAuthRejection(err)) return false;
        dispatch({ type: "LOGOUT" });
        return true;
      }
    }

    // Whatever a killed app had no chance to delete.
    deleteTemporaryFiles();
    void Image.clearDiskCache();
    const question = askUntilAnswered(restore);
    restoring.current = {
      askNow: question.askNow,
      stop: () => {
        over = true;
        question.stop();
      },
    };
    const silent = setTimeout(() => dispatch({ type: "SERVER_SILENT" }), SERVER_ANSWER_MS);
    const removeOnline = addOnlineListener((online) => {
      if (online) void question.askNow();
    });
    return () => {
      restoring.current?.stop();
      clearTimeout(silent);
      removeOnline();
    };
  }, []);
  const askServerAgain = useCallback(async () => {
    await restoring.current?.askNow();
  }, []);

  // A rejected refresh anywhere (interceptor, image retry) ends the session:
  // wipe caches and let AuthGate route back to the login screen.
  useEffect(() => {
    return onSessionExpired(() => {
      clearSessionCaches();
      dispatch({ type: "LOGOUT" });
      // Unsaved edits stay as ciphertext; the same user's next sign-in opens and sends them.
      setTimeout(() => void settleDeviceWrites().finally(forgetStorageKeys), EDITOR_CLOSE_MS);
    });
  }, []);

  // A refresh that no longer grants this device's org keeps the session: drop that org's data
  // and let AuthGate route to the organization picker.
  useEffect(() => {
    return onOrganizationLost(() => {
      clearSessionCaches();
      dispatch({
        type: "SET_ORGANIZATION",
        organizationId: null,
        organizationRole: null,
        domainAdminDomains: [],
      });
      emitAuthBoundary(null);
    });
  }, []);

  const signedInUserId = state.user?.id;
  useEffect(() => {
    if (signedInUserId) void openStorageSeed(signedInUserId);
  }, [signedInUserId]);

  // Returning to the foreground after a long background stay: refresh before
  // the first queries and images fire so they do not race an expired token.
  useEffect(() => {
    const subscription = AppState.addEventListener("change", (status) => {
      if (status !== "active") return;
      void restoring.current?.askNow();
      const token = getAccessToken();
      if (token && isTokenExpiring(token)) {
        void refreshSession().catch(() => {});
      }
      // The user or an admin may have cleared this phone while it was away.
      void syncStorageSeeds();
    });
    return () => subscription.remove();
  }, []);

  const login = useCallback(async (email: string, password: string): Promise<LoginResult> => {
    const outcome = toLoginOutcome(await authApi.login(email, password));
    if (outcome.status !== "session") return outcome;
    await handleAuthResponse(outcome.tokens, dispatch);
    return { status: "ok" };
  }, []);

  const verifyMfa = useCallback(async (challengeToken: string, code: string, method: string) => {
    const response = await authApi.verifyMfa(challengeToken, code, method);
    await handleAuthResponse(response, dispatch);
  }, []);

  const register = useCallback(
    async (email: string, username: string, password: string, fullName?: string) => {
      const response = await authApi.register(email, username, password, fullName);
      await handleAuthResponse(response, dispatch);
    },
    [],
  );

  const acceptInvitation = useCallback(
    async (
      token: string,
      username: string,
      password: string,
      fullName?: string,
    ): Promise<LoginResult> => {
      const response = await authApi.acceptInvitation(token, username, password, fullName);
      switch (response.result.case) {
        case "authResult":
          await handleAuthResponse(response.result.value, dispatch);
          return { status: "ok" };
        case "enrollmentRequired":
          return { status: "enroll", enrollmentToken: response.result.value.enrollmentToken };
        default:
          throw new Error("Unexpected invitation response");
      }
    },
    [],
  );

  // Forced MFA enrollment at login: the enrollment_token authorises only the
  // MfaService enrollment RPCs, so make it the active bearer until enrollment
  // completes and real session tokens arrive.
  const beginForcedEnrollment = useCallback((enrollmentToken: string) => {
    setAccessToken(enrollmentToken);
  }, []);

  const completeEnrollment = useCallback(async (tokens: AuthTokens) => {
    await handleAuthResponse(tokens, dispatch);
  }, []);

  const selectOrganization = useCallback(async (slug: string, organizationId?: string) => {
    const result = await withRefreshLock(async () => {
      const refreshToken = await getRefreshToken();
      if (!refreshToken) throw new Error("No refresh token");

      const response = await authApi.refreshToken(refreshToken, {
        organizationId,
        organizationSlug: slug,
      });
      // A refused grant still rotates the refresh token. Everything else stays on the current
      // org, whose access token is still valid.
      await setRefreshToken(response.refreshToken);
      if (response.organizationId) {
        setAccessToken(response.accessToken);
        setAssetCookie(response.assetCookie);
        await setStoredOrgId(response.organizationId, response.organizationSlug || slug);
      }
      return response;
    });

    if (!result.organizationId) {
      void queryClient.invalidateQueries({ queryKey: ["organizations", "mine"] });
      throw new Error("You no longer have access to that organization");
    }

    // Different tenant: cached queries and decoded images from the previous
    // org must not carry into the new context.
    clearSessionCaches();

    dispatch({
      type: "SET_ORGANIZATION",
      organizationId: result.organizationId,
      organizationRole: result.organizationRole || null,
      domainAdminDomains: [...result.domainAdminDomains],
    });
    emitAuthBoundary(result.organizationId);
  }, []);

  const logout = useCallback(
    async (options?: { discardUnsynced?: boolean }): Promise<LogoutResult> => {
      const refreshToken = await getRefreshToken().catch(() => null);
      // Before the server answered once, only the token says whose data is on this phone.
      const userId = state.user?.id ?? (refreshToken && getTokenUserId(refreshToken));
      if (userId && !options?.discardUnsynced) {
        const edits = await findUnsyncedEdits(userId);
        if (edits) return { status: "unsynced", edits };
      }
      // An answer that comes from here on must not bring the session back.
      restoring.current?.stop();
      if (userId) await clearUserSessionData(userId);
      if (refreshToken) {
        // Never rejects, since the phone is cleared also when the server could not end the session.
        const ended = authApi.logout(refreshToken);
        await (state.user ? ended : Promise.race([ended, wait(SILENT_SIGN_OUT_MS)]));
      }
      // Before the storage is cleared, so a refresh still under way cannot fill it again.
      clearSessionCaches();
      forgetStorageKeys();
      if (userId) await discardSeedTags(userId).catch(console.warn);
      await clearAuthStorage();
      dispatch({ type: "LOGOUT" });
      emitAuthBoundary(null);
      return { status: "signed_out" };
    },
    [state.user],
  );

  const value: AuthContextValue = {
    ...state,
    login,
    verifyMfa,
    register,
    acceptInvitation,
    beginForcedEnrollment,
    completeEnrollment,
    selectOrganization,
    askServerAgain,
    logout,
    holdNavigation,
    setHoldNavigation,
    loginSplashVisible,
    setLoginSplashVisible,
    signInNotice,
    setSignInNotice,
  };

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = use(ScreensAuthContext) ?? use(AuthContext);
  if (!ctx) throw new Error("useAuth must be used within AuthProvider");
  return ctx;
}
