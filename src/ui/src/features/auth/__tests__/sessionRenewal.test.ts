import { beforeEach, expect, it, vi } from "vitest";
import { Code, ConnectError, type Interceptor } from "@connectrpc/connect";
import { configureStore } from "@reduxjs/toolkit";
import { authReducer, setCredentials } from "@/features/auth/store/authSlice";
import { credentialMiddleware } from "@/features/auth/store/credentialMiddleware";
import { readStoredAuth, writeStoredAuth } from "@/features/auth/store/credentialStorage";

const shared = vi.hoisted(() => ({
  refresh: vi.fn(),
  interceptors: [] as Interceptor[],
  store: null as unknown,
}));
vi.mock("@connectrpc/connect", async (original) => ({
  ...(await original<typeof import("@connectrpc/connect")>()),
  createClient: () => ({
    refreshToken: shared.refresh,
    logout: async () => ({}),
    getCacheKeySeed: async () => ({ cacheKeySeed: new Uint8Array() }),
  }),
}));
vi.mock("@connectrpc/connect-web", () => ({
  createConnectTransport: ({ interceptors }: { interceptors?: Interceptor[] }) => {
    shared.interceptors.push(...(interceptors ?? []));
    return {};
  },
}));
vi.mock("@/config/env", () => ({ env: { apiBaseUrl: "http://test" } }));
vi.mock("@/app/storeRef", () => ({ getStoreRef: () => shared.store }));
vi.mock("@/shared/crypto/storageEncryption", () => ({
  ENCRYPTION_SEED_MISSING_EVENT: "seed-missing",
  ENCRYPTION_WIPING_EVENT: "wiping",
  forgetStorageKey: vi.fn(),
  isStorageEncryptionSupported: () => false,
  registerEncryptedDatabase: vi.fn(),
}));

const RENEWAL_HEADER = "x-uniffy-session-renewal";
const TOKEN_EXPIRY = Math.floor(Date.now() / 1000) + 3600;

/** An access token far from expiry, so the interceptor sends it without refreshing first. */
function accessToken(name: string): string {
  const payload = btoa(JSON.stringify({ exp: TOKEN_EXPIRY, name }));
  return `header.${payload}.signature`;
}

type RenewedSession = ReturnType<typeof renewedSession>;

function renewedSession(name: string) {
  return {
    accessToken: accessToken(name),
    refreshToken: `${name}-refresh`,
    sessionId: `${name}-session`,
    organizationId: "org",
    organizationSlug: "acme",
    organizationRole: "member",
    domainAdminDomains: [],
  };
}

function memoryStorage() {
  const values = new Map<string, string>();
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => {
      values.set(key, value);
    },
    removeItem: (key: string) => {
      values.delete(key);
    },
  };
}

function revoked(): ConnectError {
  return new ConnectError("Credentials have been revoked", Code.Unauthenticated);
}

async function loadApi() {
  const api = await import("@/config/api");
  const interceptor = shared.interceptors[0];
  if (!interceptor) throw new Error("the transport carries no interceptor");
  api.setMemoryAccessToken(accessToken("old"));
  return { api, interceptor };
}

function store() {
  return shared.store as ReturnType<typeof createStore>;
}

function createStore() {
  return configureStore({
    reducer: { auth: authReducer },
    middleware: (getDefault) => getDefault().concat(credentialMiddleware),
  });
}

beforeEach(() => {
  vi.resetModules();
  shared.refresh.mockReset();
  shared.refresh.mockRejectedValue(revoked());
  shared.interceptors = [];
  vi.stubGlobal("localStorage", memoryStorage());
  vi.stubGlobal("sessionStorage", memoryStorage());
  vi.stubGlobal("window", new EventTarget());
  let pending = Promise.resolve<unknown>(undefined);
  vi.stubGlobal("navigator", {
    locks: {
      request: (_key: string, work: () => Promise<unknown>) => {
        const next = pending.then(work);
        pending = next.catch(() => {});
        return next;
      },
    },
  });
  const created = createStore();
  created.dispatch(
    setCredentials({
      user: { id: "user" } as Parameters<typeof setCredentials>[0]["user"],
      accessToken: "unused",
      refreshToken: "old-refresh",
      organizationId: "org",
      organizationSlug: "acme",
      sessionId: "old-session",
    }),
  );
  shared.store = created;
});

it("a renewed session replaces the revoked one at once and keeps the tab's organization", async () => {
  const { api } = await loadApi();
  const sent: Record<string, string>[] = [];

  await api.renewSession(async (headers) => {
    sent.push(headers);
    return renewedSession("renewed");
  });

  expect(sent).toEqual([{ [RENEWAL_HEADER]: "1" }]);
  expect(api.getAccessToken()).toBe(accessToken("renewed"));
  expect(readStoredAuth()).toMatchObject({
    refreshToken: "renewed-refresh",
    currentSessionId: "renewed-session",
  });
  expect(store().getState().auth).toMatchObject({
    isAuthenticated: true,
    currentOrganizationId: "org",
    currentSessionId: "renewed-session",
  });
});

it("a request refused while the session renews retries with the new token instead of signing out", async () => {
  const { api, interceptor } = await loadApi();
  let answer!: (session: RenewedSession) => void;
  const renewing = api.renewSession(
    () =>
      new Promise<RenewedSession>((resolve) => {
        answer = resolve;
      }),
  );
  const bearers: (string | null)[] = [];
  const call = interceptor(async (req) => {
    bearers.push(req.header.get("Authorization"));
    if (bearers.length === 1) throw revoked();
    return "listed" as never;
  });

  const listing = call({
    url: "http://test/notes.v1.NotesService/ListNotes",
    header: new Headers(),
  } as never);
  await vi.waitFor(() => expect(bearers).toHaveLength(1));
  answer(renewedSession("renewed"));

  expect(await listing).toBe("listed");
  await renewing;
  expect(bearers).toEqual([`Bearer ${accessToken("old")}`, `Bearer ${accessToken("renewed")}`]);
  expect(shared.refresh).not.toHaveBeenCalled();
  expect(store().getState().auth.isAuthenticated).toBe(true);
  expect(readStoredAuth()?.refreshToken).toBe("renewed-refresh");
});

it("the renewal's own refused request falls back to a refresh and never sends the marker", async () => {
  const { api, interceptor } = await loadApi();
  shared.refresh.mockResolvedValue({ ...renewedSession("refreshed"), sessionId: "old-session" });
  const markers: boolean[] = [];
  const confirm = interceptor(async (req) => {
    markers.push(req.header.has(RENEWAL_HEADER));
    if (markers.length === 1) throw revoked();
    return renewedSession("renewed") as never;
  });

  await api.renewSession(
    async (headers) =>
      (await confirm({
        url: "http://test/auth.v1.MfaService/ConfirmEnrollment",
        header: new Headers(headers),
      } as never)) as unknown as RenewedSession,
  );

  expect(markers).toEqual([false, false]);
  expect(shared.refresh).toHaveBeenCalledOnce();
  expect(api.getAccessToken()).toBe(accessToken("renewed"));
});

it("a refresh that fails after another writer renewed the session keeps the renewed token", async () => {
  const { api } = await loadApi();
  shared.refresh.mockImplementation(async () => {
    writeStoredAuth({ ...readStoredAuth()!, refreshToken: "renewed-refresh" });
    api.setMemoryAccessToken(accessToken("renewed"));
    throw revoked();
  });

  expect(await api.refreshAccessToken()).toBeNull();
  expect(api.getAccessToken()).toBe(accessToken("renewed"));
});
