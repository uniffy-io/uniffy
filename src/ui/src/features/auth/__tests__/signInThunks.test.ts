import { beforeEach, expect, it, vi } from "vitest";
import { combineReducers, configureStore, isAction, type Middleware } from "@reduxjs/toolkit";
import { create } from "@bufbuild/protobuf";
import { timestampFromDate } from "@bufbuild/protobuf/wkt";
import { Code, ConnectError } from "@connectrpc/connect";
import { OrganizationRole } from "@uniffy/proto/common/v1/common_pb";
import { MyOrganizationSchema } from "@uniffy/proto/organizations/v1/organizations_pb";
import type { AppDispatch } from "@/app/store";
import { sessionScopeMiddleware } from "@/app/sessionScopeMiddleware";
import { getAccessToken, setMemoryAccessToken } from "@/config/api";
import { authReducer } from "@/features/auth/store/authSlice";
import { credentialMiddleware } from "@/features/auth/store/credentialMiddleware";
import { readStoredAuth } from "@/features/auth/store/credentialStorage";
import {
  readLastOrganization,
  readLastOrganizationSlug,
  writeLastOrganization,
  writeLastOrganizationSlug,
} from "@/features/auth/store/lastOrganizationStorage";
import { organizationsReducer } from "@/features/auth/store/organizationsSlice";
import {
  completeSignIn,
  restoreAccount,
  signInWithPassword,
  type SignInResult,
} from "@/features/auth/store/signInThunks";
import { readTabOrganization } from "@/features/auth/store/tabOrganizationStorage";
import {
  accountDeletionNoticeMessage,
  readAccountDeletionNotice,
  writeAccountDeletionNotice,
} from "@/features/auth/utils/accountDeletionNotice";
import { restoreRefusalMessage } from "@/features/auth/utils/restoreRefusal";
import { setPreferredTimeZone } from "@/shared/utils/timezone";

const shared = vi.hoisted(() => ({
  refresh: vi.fn(),
  list: vi.fn(),
  me: vi.fn(),
  login: vi.fn(),
  restore: vi.fn(),
}));
vi.mock("@connectrpc/connect", async (original) => ({
  ...(await original<typeof import("@connectrpc/connect")>()),
  createClient: () => ({
    refreshToken: shared.refresh,
    listMyOrganizations: shared.list,
    getCurrentUser: shared.me,
    login: shared.login,
    restoreAccount: shared.restore,
    getCacheKeySeed: async () => ({ cacheKeySeed: new Uint8Array() }),
  }),
}));
vi.mock("@connectrpc/connect-web", () => ({ createConnectTransport: () => ({}) }));
vi.mock("@/config/env", () => ({ env: { apiBaseUrl: "http://test" } }));
vi.mock("@/shared/crypto/storageEncryption", () => ({
  ENCRYPTION_SEED_MISSING_EVENT: "seed-missing",
  ENCRYPTION_WIPING_EVENT: "wiping",
  forgetStorageKey: vi.fn(),
  isStorageEncryptionSupported: () => false,
  registerEncryptedDatabase: vi.fn(),
}));

function membership(slug: string, suspended = false) {
  return create(MyOrganizationSchema, {
    organization: { id: `org-${slug}`, name: slug, slug },
    role: OrganizationRole.MEMBER,
    suspended,
  });
}

function mint(slug: string) {
  return {
    accessToken: `access-${slug}`,
    refreshToken: `refresh-${slug}`,
    organizationId: `org-${slug}`,
    organizationSlug: slug,
    organizationRole: "MEMBER",
    sessionId: "session",
    domainAdminDomains: [],
  };
}

const login: SignInResult = {
  accessToken: "login-access",
  refreshToken: "login-refresh",
  sessionId: "session",
  domainAdminDomains: [],
};

let actions: string[] = [];
let store = createStore();

function createStore() {
  const observer: Middleware = () => (next) => (action) => {
    if (isAction(action)) actions.push(action.type);
    return next(action);
  };
  return configureStore({
    reducer: combineReducers({ auth: authReducer, organizations: organizationsReducer }),
    middleware: (defaults) =>
      defaults().prepend(sessionScopeMiddleware).concat(credentialMiddleware, observer),
  });
}

function signIn(result: SignInResult) {
  return (store.dispatch as AppDispatch)(completeSignIn(result)).unwrap();
}

function credentialDispatches() {
  return actions.filter((type) => type === "auth/setCredentials").length;
}

beforeEach(() => {
  shared.refresh.mockReset();
  shared.list.mockReset();
  shared.me.mockReset();
  shared.login.mockReset();
  shared.restore.mockReset();
  shared.me.mockResolvedValue({
    id: "user",
    email: "user@example.com",
    username: "user",
    fullName: "User",
    isActive: true,
    isSystemAdmin: false,
    emailVerified: true,
    hasAvatar: false,
  });
  for (const name of ["localStorage", "sessionStorage"]) {
    const values = new Map<string, string>();
    vi.stubGlobal(name, {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => {
        values.set(key, value);
      },
      removeItem: (key: string) => {
        values.delete(key);
      },
    });
  }
  vi.stubGlobal("window", new EventTarget());
  setMemoryAccessToken(null);
  actions = [];
  store = createStore();
});

it("signs a single-organization user straight into that organization", async () => {
  shared.list.mockResolvedValue({ organizations: [membership("acme")] });
  shared.refresh.mockResolvedValue(mint("acme"));

  await expect(signIn(login)).resolves.toEqual({ organizationId: "org-acme" });

  expect(shared.refresh).toHaveBeenCalledWith({
    refreshToken: "login-refresh",
    organizationId: "org-acme",
    organizationSlug: "acme",
  });
  expect(credentialDispatches()).toBe(1);
  // The credentials carry the tab's organization; nothing else writes it.
  expect(readTabOrganization("user")).toEqual({ id: "org-acme", slug: "acme" });
  expect(store.getState().auth).toMatchObject({
    currentOrganizationId: "org-acme",
    currentOrganizationSlug: "acme",
    refreshToken: "refresh-acme",
    isAuthenticated: true,
  });
  expect(readStoredAuth()?.refreshToken).toBe("refresh-acme");
  expect(getAccessToken()).toBe("access-acme");
  expect(readLastOrganizationSlug("user")).toBe("acme");
});

it("signs a multi-organization user into the organization remembered on this device", async () => {
  writeLastOrganizationSlug("user", "globex");
  shared.list.mockResolvedValue({ organizations: [membership("acme"), membership("globex")] });
  shared.refresh.mockResolvedValue(mint("globex"));

  await expect(signIn(login)).resolves.toEqual({ organizationId: "org-globex" });

  expect(shared.refresh).toHaveBeenCalledWith({
    refreshToken: "login-refresh",
    organizationId: "org-globex",
    organizationSlug: "globex",
  });
  expect(credentialDispatches()).toBe(1);
  expect(store.getState().auth.currentOrganizationId).toBe("org-globex");
  expect(store.getState().organizations.items.map((item) => item.slug)).toEqual(["acme", "globex"]);
});

it("finds the remembered organization by id after a slug rename and records the new slug", async () => {
  writeLastOrganization("user", { id: "org-globex", slug: "globex-old" });
  shared.list.mockResolvedValue({ organizations: [membership("acme"), membership("globex")] });
  shared.refresh.mockResolvedValue(mint("globex"));

  await expect(signIn(login)).resolves.toEqual({ organizationId: "org-globex" });

  expect(shared.refresh).toHaveBeenCalledWith({
    refreshToken: "login-refresh",
    organizationId: "org-globex",
    organizationSlug: "globex",
  });
  expect(readLastOrganization("user")).toEqual({ id: "org-globex", slug: "globex" });
});

it("forgets a remembered id that is no longer listed even when another organization took its slug", async () => {
  writeLastOrganization("user", { id: "org-gone", slug: "globex" });
  shared.list.mockResolvedValue({ organizations: [membership("acme"), membership("globex")] });

  await expect(signIn(login)).resolves.toEqual({ organizationId: null });

  expect(shared.refresh).not.toHaveBeenCalled();
  expect(readLastOrganization("user")).toBeNull();
});

it("adds the id to a record that names the organization by slug alone", async () => {
  writeLastOrganizationSlug("user", "globex");
  shared.list.mockResolvedValue({
    organizations: [membership("acme"), membership("globex", true)],
  });

  await expect(signIn(login)).resolves.toEqual({ organizationId: null });

  expect(readLastOrganization("user")).toEqual({ id: "org-globex", slug: "globex" });
});

it("leaves a multi-organization user without a memory to the welcome page", async () => {
  shared.list.mockResolvedValue({ organizations: [membership("acme"), membership("globex")] });

  await expect(signIn(login)).resolves.toEqual({ organizationId: null });

  expect(shared.refresh).not.toHaveBeenCalled();
  expect(credentialDispatches()).toBe(1);
  expect(store.getState().auth).toMatchObject({
    currentOrganizationId: null,
    refreshToken: "login-refresh",
    isAuthenticated: true,
  });
  expect(store.getState().organizations.status).toBe("ready");
  expect(getAccessToken()).toBe("login-access");
});

it("forgets a remembered organization that is no longer listed", async () => {
  writeLastOrganizationSlug("user", "initech");
  shared.list.mockResolvedValue({ organizations: [membership("acme"), membership("globex")] });

  await expect(signIn(login)).resolves.toEqual({ organizationId: null });

  expect(readLastOrganizationSlug("user")).toBeNull();
  expect(shared.refresh).not.toHaveBeenCalled();
  expect(store.getState().auth.currentOrganizationId).toBeNull();
});

it("does not mint a remembered organization that is suspended", async () => {
  writeLastOrganizationSlug("user", "globex");
  shared.list.mockResolvedValue({
    organizations: [membership("acme"), membership("globex", true)],
  });

  await expect(signIn(login)).resolves.toEqual({ organizationId: null });

  expect(shared.refresh).not.toHaveBeenCalled();
  expect(readLastOrganizationSlug("user")).toBe("globex");
});

it("signs in org-less on the rotated token when the grant ends before the mint", async () => {
  writeLastOrganizationSlug("user", "acme");
  shared.list.mockResolvedValue({ organizations: [membership("acme")] });
  shared.refresh.mockResolvedValue({
    accessToken: "access-orgless",
    refreshToken: "refresh-rotated",
    organizationId: "",
    organizationSlug: "",
    organizationRole: "",
    sessionId: "session",
    domainAdminDomains: [],
  });

  await expect(signIn(login)).resolves.toEqual({ organizationId: null });

  expect(readLastOrganizationSlug("user")).toBeNull();
  expect(credentialDispatches()).toBe(1);
  expect(store.getState().auth).toMatchObject({
    currentOrganizationId: null,
    currentOrganizationSlug: null,
    refreshToken: "refresh-rotated",
  });
  expect(getAccessToken()).toBe("access-orgless");
});

it("keeps an organization-bound result as is and skips the list", async () => {
  await expect(
    signIn({ ...login, organizationId: "org-acme", organizationSlug: "acme" }),
  ).resolves.toEqual({ organizationId: "org-acme" });

  expect(shared.list).not.toHaveBeenCalled();
  expect(shared.refresh).not.toHaveBeenCalled();
  expect(credentialDispatches()).toBe(1);
  expect(store.getState().auth.currentOrganizationId).toBe("org-acme");
  expect(readLastOrganizationSlug("user")).toBe("acme");
  expect(getAccessToken()).toBe("login-access");
});

it("drops the fresh access token when the user cannot be loaded", async () => {
  shared.me.mockRejectedValue(new Error("network unavailable"));

  await expect(signIn(login)).rejects.toBe("network unavailable");

  expect(credentialDispatches()).toBe(0);
  expect(store.getState().auth.isAuthenticated).toBe(false);
  expect(getAccessToken()).toBeNull();
});

const password = { email: "user@example.com", password: "secret" };
const SCHEDULED_FOR = new Date("2027-01-13T09:00:00Z");

function signInWith(credentials: { email: string; password: string }) {
  return (store.dispatch as AppDispatch)(signInWithPassword(credentials));
}

function pendingDeletion(paidPlanEnded = false) {
  return {
    result: {
      case: "pendingDeletion",
      value: {
        restoreToken: "restore-token",
        scheduledFor: timestampFromDate(SCHEDULED_FOR),
        secondFactorRequired: false,
        paidPlanEnded,
      },
    },
  };
}

it("completes the sign-in when the password is all the server needs", async () => {
  shared.login.mockResolvedValue({
    result: { case: "authResult", value: { ...mint("acme"), accessToken: "login-access" } },
  });

  await expect(signInWith(password)).resolves.toEqual({ kind: "signed-in" });

  expect(shared.login).toHaveBeenCalledWith(password);
  expect(store.getState().auth).toMatchObject({
    isAuthenticated: true,
    currentOrganizationId: "org-acme",
  });
});

it("hands the challenge and the enrollment token on without a session", async () => {
  shared.login.mockResolvedValueOnce({
    result: { case: "mfaChallenge", value: { challengeToken: "challenge" } },
  });
  await expect(signInWith(password)).resolves.toEqual({ kind: "mfa", challengeToken: "challenge" });

  shared.login.mockResolvedValueOnce({
    result: { case: "enrollmentRequired", value: { enrollmentToken: "enroll" } },
  });
  await expect(signInWith(password)).resolves.toEqual({
    kind: "enrollment",
    enrollmentToken: "enroll",
  });

  expect(credentialDispatches()).toBe(0);
});

it("offers a restore and issues no session for an account scheduled for deletion", async () => {
  shared.login.mockResolvedValue(pendingDeletion());

  await expect(signInWith(password)).resolves.toEqual({
    kind: "pending-deletion",
    restoreToken: "restore-token",
    scheduledFor: SCHEDULED_FOR.toISOString(),
    secondFactorRequired: false,
    paidPlanEnded: false,
  });

  expect(shared.me).not.toHaveBeenCalled();
  expect(credentialDispatches()).toBe(0);
  expect(store.getState().auth.isAuthenticated).toBe(false);
  expect(getAccessToken()).toBeNull();
});

it("restores the account, then signs in again through the usual second step", async () => {
  writeAccountDeletionNotice({ scheduledFor: SCHEDULED_FOR.toISOString(), immediate: false });
  shared.login.mockResolvedValueOnce(pendingDeletion());
  const outcome = await signInWith(password);
  if (outcome.kind !== "pending-deletion") throw new Error("expected a pending deletion");

  shared.restore.mockResolvedValue({});
  await (store.dispatch as AppDispatch)(restoreAccount(outcome.restoreToken));

  expect(shared.restore).toHaveBeenCalledWith({ restoreToken: "restore-token" });
  // The restore issues no session of its own.
  expect(credentialDispatches()).toBe(0);
  expect(readAccountDeletionNotice()).toBeNull();

  shared.login.mockResolvedValueOnce({
    result: { case: "mfaChallenge", value: { challengeToken: "challenge" } },
  });
  await expect(signInWith(password)).resolves.toEqual({ kind: "mfa", challengeToken: "challenge" });
});

it("sends the verification code with the restore when the account has two factor", async () => {
  shared.restore.mockResolvedValue({});

  await (store.dispatch as AppDispatch)(
    restoreAccount("restore-token", { code: "123456", method: "totp" }),
  );

  expect(shared.restore).toHaveBeenCalledWith({
    restoreToken: "restore-token",
    secondFactorCode: "123456",
    secondFactorMethod: "totp",
  });
});

it("rejects a refused restore with the server's answer and keeps the notice", async () => {
  writeAccountDeletionNotice({ scheduledFor: SCHEDULED_FOR.toISOString(), immediate: false });
  const expired = new ConnectError("Sign in again to restore the account", Code.Unauthenticated);
  shared.restore.mockRejectedValue(expired);

  await expect((store.dispatch as AppDispatch)(restoreAccount("stale"))).rejects.toBe(expired);

  expect(readAccountDeletionNotice()).not.toBeNull();
  expect(store.getState().auth.isAuthenticated).toBe(false);
});

it("sends an expired restore back to sign in again", () => {
  expect(restoreRefusalMessage(new ConnectError("expired", Code.Unauthenticated))).toBe(
    "That took too long. Sign in again to restore your account.",
  );
  expect(restoreRefusalMessage(new ConnectError("Account deletion not found", Code.NotFound))).toBe(
    "This account is no longer scheduled for deletion. Sign in again.",
  );
  expect(restoreRefusalMessage(new ConnectError("not cancellable", Code.FailedPrecondition))).toBe(
    "This account can no longer be restored by signing in. Write to the people who run this Uniffy server.",
  );
  expect(restoreRefusalMessage("offline")).toBe("Could not restore the account. Try again.");
});

it("forgets the deletion notice once any sign-in completes", async () => {
  writeAccountDeletionNotice({ scheduledFor: SCHEDULED_FOR.toISOString(), immediate: false });

  await signIn({ ...login, organizationId: "org-acme", organizationSlug: "acme" });

  expect(readAccountDeletionNotice()).toBeNull();
});

it("hands on that a paid plan ended with the deletion", async () => {
  shared.login.mockResolvedValue(pendingDeletion(true));

  await expect(signInWith(password)).resolves.toMatchObject({
    kind: "pending-deletion",
    paidPlanEnded: true,
  });
});

it("words the sign-in notice for a scheduled and for an immediate deletion", () => {
  setPreferredTimeZone("Europe/Sofia");
  expect(
    accountDeletionNoticeMessage({ scheduledFor: "2027-01-13T09:00:00.000Z", immediate: false }),
  ).toBe(
    "Your account is scheduled for deletion on Jan 13, 2027, 11:00 AM GMT+2. Sign in before then to restore it.",
  );
  setPreferredTimeZone(null);
  expect(accountDeletionNoticeMessage({ scheduledFor: null, immediate: true })).toBe(
    "Your account is being deleted. This cannot be undone.",
  );
});

it("does not claim a deletion that got no answer, and says how to find out", () => {
  const lost = { scheduledFor: null, unconfirmed: true };

  expect(accountDeletionNoticeMessage({ ...lost, immediate: false })).toBe(
    "Your request to delete your account got no answer, so it may have gone through. Sign in to find out. If the account is scheduled for deletion, you can restore it there.",
  );
  expect(accountDeletionNoticeMessage({ ...lost, immediate: true })).toBe(
    "Your request to delete your account got no answer, so it may have gone through. Sign in to find out. If that no longer works, the account is being deleted.",
  );
});
