import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Provider } from "react-redux";
import { combineReducers, configureStore } from "@reduxjs/toolkit";
import { timestampFromDate } from "@bufbuild/protobuf/wkt";
import { Code, ConnectError } from "@connectrpc/connect";
import { AccountDeletionOrganizationOutcome as Outcome } from "@uniffy/proto/users/v1/users_pb";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { authReducer, setCredentials } from "@/features/auth/store/authSlice";
import { organizationsReducer } from "@/features/auth/store/organizationsSlice";
import { readAccountDeletionNotice } from "@/features/auth/utils/accountDeletionNotice";
import {
  useAccountDeletion,
  type AccountDeletionControls,
} from "@/features/settings/hooks/useAccountDeletion";

const shared = vi.hoisted(() => ({
  preview: vi.fn(),
  remove: vi.fn(),
  signOut: vi.fn(),
  scan: vi.fn(),
  listPending: vi.fn(),
}));
vi.mock("@connectrpc/connect", async (original) => ({
  ...(await original<typeof import("@connectrpc/connect")>()),
  createClient: () => ({
    getAccountDeletionPreview: shared.preview,
    deleteMyAccount: shared.remove,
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
vi.mock("@/features/auth/hooks/useSignOut", () => ({
  clearSessionCaches: vi.fn(),
  scanUnsyncedEdits: shared.scan,
  usePendingOrganizations: () => shared.listPending,
  useSignOut: () => shared.signOut,
}));
vi.mock("@/features/realtime/persistence/encryptedYjsPersistence", () => ({
  purgeCleanSnapshots: vi.fn(),
}));

const SCHEDULED_FOR = new Date("2027-01-13T09:00:00Z");

let store = createStore();

function createStore() {
  return configureStore({
    reducer: combineReducers({ auth: authReducer, organizations: organizationsReducer }),
  });
}

function Account({ expose }: { expose: (controls: AccountDeletionControls) => void }) {
  expose(useAccountDeletion());
  return null;
}

/** The controls as the mounted dialog receives them. */
function mountAccountDeletion(): AccountDeletionControls {
  let mounted: AccountDeletionControls | undefined;
  const account = createElement(Account, { expose: (controls) => (mounted = controls) });
  renderToStaticMarkup(createElement(Provider, { store, children: account }));
  if (!mounted) throw new Error("account deletion was not mounted");
  return mounted;
}

const request = { password: "secret", deleteAuthoredContent: true, graceDays: 30 };

beforeEach(() => {
  for (const mock of Object.values(shared)) mock.mockReset();
  shared.signOut.mockResolvedValue(true);
  const values = new Map<string, string>();
  vi.stubGlobal("sessionStorage", {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => {
      values.set(key, value);
    },
    removeItem: (key: string) => {
      values.delete(key);
    },
  });
  store = createStore();
  store.dispatch(
    setCredentials({
      user: { id: "user" } as Parameters<typeof setCredentials>[0]["user"],
      accessToken: "access",
      refreshToken: "refresh",
      organizationId: "org-acme",
    }),
  );
});

describe("loadPreview", () => {
  it("resolves the preview grouped for the dialog", async () => {
    shared.preview.mockResolvedValue({
      organizations: [
        {
          organizationId: "org-acme",
          name: "Acme",
          slug: "acme",
          role: "OWNER",
          outcome: Outcome.TRANSFER_REQUIRED,
          otherActiveMemberCount: 3,
          authoredContentKept: false,
          paidPlanEnds: false,
          integrationConnections: [],
        },
      ],
      formerOrganizationNames: [],
      graceDays: 30,
      scheduledFor: timestampFromDate(SCHEDULED_FOR),
      secondFactorRequired: false,
      passwordSet: true,
      lastSystemAdmin: false,
    });

    const preview = await mountAccountDeletion().loadPreview();

    expect(preview.transferRequired.map((entry) => entry.name)).toEqual(["Acme"]);
    expect(preview.scheduledFor).toBe(SCHEDULED_FOR.toISOString());
  });

  it("rejects with the server's refusal", async () => {
    const refusal = new ConnectError("offline", Code.Unavailable);
    shared.preview.mockRejectedValue(refusal);

    await expect(mountAccountDeletion().loadPreview()).rejects.toBe(refusal);
  });
});

describe("findUnsyncedEdits", () => {
  it("resolves null when every edit reached the server", async () => {
    shared.scan.mockResolvedValue(false);

    await expect(mountAccountDeletion().findUnsyncedEdits()).resolves.toBeNull();
    expect(shared.scan).toHaveBeenCalledWith("user");
    expect(shared.listPending).not.toHaveBeenCalled();
  });

  it("names the organizations that hold unsynced edits", async () => {
    const pending = [{ id: "org-acme", organization: null }];
    shared.scan.mockResolvedValue(true);
    shared.listPending.mockResolvedValue(pending);

    await expect(mountAccountDeletion().findUnsyncedEdits()).resolves.toBe(pending);
  });
});

describe("deleteAccount", () => {
  it("clears this device and leaves the sign-in notice once the server accepts", async () => {
    shared.remove.mockResolvedValue({ scheduledFor: timestampFromDate(SCHEDULED_FOR) });

    await mountAccountDeletion().deleteAccount(request);

    // The server ends sessions before it answers, which can outlast the default deadline.
    expect(shared.remove).toHaveBeenCalledWith(
      {
        password: "secret",
        secondFactorCode: undefined,
        secondFactorMethod: undefined,
        deleteAuthoredContent: true,
      },
      { timeoutMs: 60_000 },
    );
    // The server ended every session, so the wipe sends no logout and asks nothing more.
    expect(shared.signOut).toHaveBeenCalledExactlyOnceWith({
      discardUnsynced: true,
      sessionEnded: true,
    });
    expect(readAccountDeletionNotice()).toEqual({
      scheduledFor: SCHEDULED_FOR.toISOString(),
      immediate: false,
    });
  });

  it("stores the notice before the device is cleared", async () => {
    shared.remove.mockResolvedValue({ scheduledFor: timestampFromDate(SCHEDULED_FOR) });
    let noticeAtSignOut: unknown = null;
    shared.signOut.mockImplementation(async () => {
      noticeAtSignOut = readAccountDeletionNotice();
      return true;
    });

    await mountAccountDeletion().deleteAccount(request);

    expect(noticeAtSignOut).not.toBeNull();
  });

  it("sends the code and its method for an account with two-factor authentication", async () => {
    shared.remove.mockResolvedValue({ scheduledFor: timestampFromDate(SCHEDULED_FOR) });

    await mountAccountDeletion().deleteAccount({
      ...request,
      secondFactor: { code: "abcd-efgh", method: "recovery_code" },
    });

    expect(shared.remove).toHaveBeenCalledWith(
      expect.objectContaining({
        secondFactorCode: "abcd-efgh",
        secondFactorMethod: "recovery_code",
      }),
      expect.anything(),
    );
  });

  it("marks the notice as final when no waiting period applies", async () => {
    shared.remove.mockResolvedValue({ scheduledFor: timestampFromDate(SCHEDULED_FOR) });

    await mountAccountDeletion().deleteAccount({ ...request, graceDays: 0 });

    expect(readAccountDeletionNotice()).toMatchObject({ immediate: true });
  });

  it("stays signed in and leaves no notice when the password is refused", async () => {
    const refusal = new ConnectError(
      "The password or verification code is incorrect",
      Code.PermissionDenied,
    );
    shared.remove.mockRejectedValue(refusal);

    await expect(mountAccountDeletion().deleteAccount(request)).rejects.toBe(refusal);

    expect(shared.signOut).not.toHaveBeenCalled();
    expect(readAccountDeletionNotice()).toBeNull();
    expect(store.getState().auth.isAuthenticated).toBe(true);
  });

  it("has the notice in place while the request is under way", async () => {
    let noticeDuringCall: unknown = null;
    shared.remove.mockImplementation(async () => {
      noticeDuringCall = readAccountDeletionNotice();
      return { scheduledFor: timestampFromDate(SCHEDULED_FOR) };
    });

    await mountAccountDeletion().deleteAccount(request);

    expect(noticeDuringCall).toEqual({ scheduledFor: null, immediate: false, unconfirmed: true });
    expect(readAccountDeletionNotice()).not.toHaveProperty("unconfirmed");
  });

  it.each([
    ["the deadline passed", new ConnectError("the operation timed out", Code.DeadlineExceeded)],
    ["the connection dropped", ConnectError.from(new TypeError("Failed to fetch"))],
    ["a gateway answered instead", new ConnectError("HTTP 502", Code.Unavailable)],
  ])("keeps an open notice for the sign-in page when %s", async (_case, lost) => {
    shared.remove.mockRejectedValue(lost);

    await expect(mountAccountDeletion().deleteAccount(request)).rejects.toBe(lost);

    expect(shared.signOut).not.toHaveBeenCalled();
    expect(readAccountDeletionNotice()).toEqual({
      scheduledFor: null,
      immediate: false,
      unconfirmed: true,
    });
  });

  it("keeps the notice when a second try after a lost answer meets the ended session", async () => {
    const { deleteAccount } = mountAccountDeletion();
    shared.remove.mockRejectedValueOnce(new ConnectError("timed out", Code.DeadlineExceeded));
    await expect(deleteAccount(request)).rejects.toThrow();
    shared.remove.mockRejectedValueOnce(new ConnectError("expired", Code.Unauthenticated));
    await expect(deleteAccount(request)).rejects.toThrow();

    expect(readAccountDeletionNotice()).toMatchObject({ unconfirmed: true });
  });

  it("drops the notice when a second try proves that the account still stands", async () => {
    const { deleteAccount } = mountAccountDeletion();
    shared.remove.mockRejectedValueOnce(new ConnectError("timed out", Code.DeadlineExceeded));
    await expect(deleteAccount(request)).rejects.toThrow();
    shared.remove.mockRejectedValueOnce(new ConnectError("wrong", Code.PermissionDenied));
    await expect(deleteAccount(request)).rejects.toThrow();

    expect(readAccountDeletionNotice()).toBeNull();
  });
});
