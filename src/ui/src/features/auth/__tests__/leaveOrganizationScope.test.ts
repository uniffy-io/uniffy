import { beforeEach, expect, it, vi } from "vitest";
import {
  combineReducers,
  configureStore,
  isAction,
  type Middleware,
  type Store,
} from "@reduxjs/toolkit";
import { Code, ConnectError } from "@connectrpc/connect";
import type { AppDispatch, RootState } from "@/app/store";
import { sessionScopeMiddleware } from "@/app/sessionScopeMiddleware";
import { setStoreRef } from "@/app/storeRef";
import {
  expectOrganizationLoss,
  ORGANIZATION_LOST_EVENT,
  refreshAccessToken,
  setMemoryAccessToken,
  takePendingOrganizationLost,
  type OrganizationLostDetail,
} from "@/config/api";
import {
  leaveCurrentOrganizationScope,
  WELCOME_PATH,
} from "@/features/auth/components/leaveOrganizationScope";
import { clearSessionCaches } from "@/features/auth/hooks/useSignOut";
import { authReducer, setCredentials } from "@/features/auth/store/authSlice";
import { credentialMiddleware } from "@/features/auth/store/credentialMiddleware";
import { readTabOrganization } from "@/features/auth/store/tabOrganizationStorage";
import { purgeCleanSnapshots } from "@/features/realtime/persistence/encryptedYjsPersistence";

const shared = vi.hoisted(() => ({ refresh: vi.fn() }));
vi.mock("@connectrpc/connect", async (original) => ({
  ...(await original<typeof import("@connectrpc/connect")>()),
  createClient: () => ({ refreshToken: shared.refresh }),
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
vi.mock("@/features/auth/hooks/useSignOut", () => ({ clearSessionCaches: vi.fn() }));
vi.mock("@/features/realtime/persistence/encryptedYjsPersistence", () => ({
  purgeCleanSnapshots: vi.fn(),
}));

const orgLessMint = {
  accessToken: "access-none",
  refreshToken: "second",
  organizationId: "",
  organizationSlug: "",
  organizationRole: "",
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
    reducer: combineReducers({ auth: authReducer }),
    middleware: (defaults) =>
      defaults().prepend(sessionScopeMiddleware).concat(credentialMiddleware, observer),
  });
}

function dispatch() {
  return store.dispatch as AppDispatch;
}

/** Leaves the way the leave and delete flows do: the loss is armed before their RPC. */
function leave(navigate = vi.fn()) {
  const releaseExpectedLoss = expectOrganizationLoss("org-acme");
  return leaveCurrentOrganizationScope(dispatch(), {
    organizationId: "org-acme",
    userId: "user",
    navigate,
    releaseExpectedLoss,
  });
}

beforeEach(() => {
  shared.refresh.mockReset();
  vi.mocked(clearSessionCaches).mockReset().mockResolvedValue(true);
  vi.mocked(purgeCleanSnapshots).mockReset().mockResolvedValue(0);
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
  vi.stubGlobal("navigator", {
    locks: { request: (_key: string, work: () => Promise<unknown>) => work() },
  });
  store = createStore();
  setStoreRef(store as unknown as Store<RootState>);
  store.dispatch(
    setCredentials({
      user: { id: "user" } as Parameters<typeof setCredentials>[0]["user"],
      accessToken: "access-acme",
      refreshToken: "first",
      organizationId: "org-acme",
      organizationSlug: "acme",
      organizationRole: "OWNER",
      sessionId: "session",
    }),
  );
  setMemoryAccessToken("access-acme");
  takePendingOrganizationLost("user");
  actions = [];
});

it("drops the organization's caches, lands org-less credentials and opens the welcome page", async () => {
  shared.refresh.mockResolvedValue(orgLessMint);
  const navigate = vi.fn();

  await leave(navigate);

  expect(clearSessionCaches).toHaveBeenCalledWith(expect.any(Function), {
    reason: "lost-grant",
    organizationId: "org-acme",
    userId: "user",
    preserveCurrentScope: false,
  });
  expect(purgeCleanSnapshots).toHaveBeenCalledWith("user", "org-acme");
  expect(actions[0]).toBe("auth/resetOrganizationScope");
  expect(shared.refresh).toHaveBeenCalledWith(
    expect.objectContaining({ refreshToken: "first", organizationId: "org-acme" }),
  );
  expect(store.getState().auth.currentOrganizationId).toBeNull();
  expect(store.getState().auth.currentOrganizationRole).toBeNull();
  expect(readTabOrganization("user")).toBeNull();
  expect(navigate).toHaveBeenCalledWith(WELCOME_PATH, { replace: true });
  expect(navigate.mock.invocationCallOrder[0]).toBeGreaterThan(
    shared.refresh.mock.invocationCallOrder[0],
  );
});

it("takes the loss the refresh announces so no later mount replays it as a warning", async () => {
  shared.refresh.mockResolvedValue(orgLessMint);
  const announced = vi.fn();
  window.addEventListener(ORGANIZATION_LOST_EVENT, announced);

  await leave();

  expect(announced).toHaveBeenCalledOnce();
  expect(takePendingOrganizationLost("user")).toBeNull();
});

function recordLosses(): OrganizationLostDetail[] {
  const details: OrganizationLostDetail[] = [];
  window.addEventListener(ORGANIZATION_LOST_EVENT, (event) => {
    details.push((event as CustomEvent<OrganizationLostDetail>).detail);
  });
  return details;
}

it("marks the loss expected for a lost-grant listener that is already mounted", async () => {
  shared.refresh.mockResolvedValue(orgLessMint);
  const losses = recordLosses();

  await leave();

  expect(losses).toEqual([{ organizationId: "org-acme", expected: true }]);
});

it("announces a later loss of the same organization as unexpected", async () => {
  shared.refresh.mockResolvedValue(orgLessMint);
  await leave();
  store.dispatch(
    setCredentials({
      user: { id: "user" } as Parameters<typeof setCredentials>[0]["user"],
      accessToken: "access-acme",
      refreshToken: "second",
      organizationId: "org-acme",
      organizationSlug: "acme",
      organizationRole: "MEMBER",
      sessionId: "session",
    }),
  );
  const losses = recordLosses();

  await refreshAccessToken();

  expect(losses).toEqual([{ organizationId: "org-acme" }]);
  expect(losses[0]?.expected).toBeUndefined();
});

it("still leaves for the welcome page when the refresh fails", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  shared.refresh.mockRejectedValue(new ConnectError("offline", Code.Unavailable));
  const navigate = vi.fn();

  await leave(navigate);

  expect(actions).toContain("auth/resetOrganizationScope");
  expect(navigate).toHaveBeenCalledWith(WELCOME_PATH, { replace: true });
});

it("marks a loss that another refresh announces while the leave call is still out", async () => {
  shared.refresh.mockResolvedValue(orgLessMint);
  const losses = recordLosses();
  const releaseExpectedLoss = expectOrganizationLoss("org-acme");

  // The server published the revoke before it answered, and another path refreshed meanwhile.
  await refreshAccessToken();
  await leaveCurrentOrganizationScope(dispatch(), {
    organizationId: "org-acme",
    userId: "user",
    navigate: vi.fn(),
    releaseExpectedLoss,
  });

  expect(losses).toEqual([{ organizationId: "org-acme", expected: true }]);
});

it("releases the caller's mark once the tab has left", async () => {
  shared.refresh.mockResolvedValue(orgLessMint);
  const releaseExpectedLoss = vi.fn();

  await leaveCurrentOrganizationScope(dispatch(), {
    organizationId: "org-acme",
    userId: "user",
    navigate: vi.fn(),
    releaseExpectedLoss,
  });

  expect(releaseExpectedLoss).toHaveBeenCalledOnce();
});
