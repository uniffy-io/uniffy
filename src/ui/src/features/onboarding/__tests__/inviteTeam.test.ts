import { configureStore } from "@reduxjs/toolkit";
import { BinaryWriter, WireType } from "@bufbuild/protobuf/wire";
import { Code, ConnectError } from "@connectrpc/connect";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { OrganizationRole } from "@uniffy/proto/common/v1/common_pb";
import type { AppDispatch } from "@/app/store";
import { billingReducer } from "@/features/billing/store/billingSlice";
import { fetchBillingEnabled } from "@/features/billing/store/billingThunks";
import { inviteTeam } from "@/features/onboarding/store/onboardingSetupThunks";

const mocks = vi.hoisted(() => ({ invite: vi.fn(), authConfig: vi.fn() }));

vi.mock("@connectrpc/connect-web", () => ({ createConnectTransport: () => ({}) }));
vi.mock("@/config/env", () => ({ env: { apiBaseUrl: "http://test" } }));
vi.mock("@/shared/crypto/storageEncryption", () => ({
  ENCRYPTION_SEED_MISSING_EVENT: "seed-missing",
  ENCRYPTION_WIPING_EVENT: "wiping",
  forgetStorageKey: vi.fn(),
  isStorageEncryptionSupported: () => false,
  registerEncryptedDatabase: vi.fn(),
}));
vi.mock("@/features/admin/api/invitationsApi", () => ({
  invitationsApi: { invite: mocks.invite },
}));
vi.mock("@/features/auth/api/authApi", () => ({
  authApi: { getAuthConfig: mocks.authConfig },
}));

function memberLimitRefusal(): ConnectError {
  const error = new ConnectError(
    "Organization has reached its member cap of 10",
    Code.InvalidArgument,
  );
  const value = new BinaryWriter()
    .tag(1, WireType.LengthDelimited)
    .string("member_limit_reached")
    .tag(2, WireType.LengthDelimited)
    .string("uniffy")
    .finish();
  error.details.push({ type: "google.rpc.ErrorInfo", value });
  return error;
}

function makeStore(role: string, billingEnabled: boolean | null) {
  const store = configureStore({
    reducer: {
      auth: () => ({ currentOrganizationId: "org", currentOrganizationRole: role }),
      billing: billingReducer,
    },
  });
  if (billingEnabled !== null) {
    store.dispatch(fetchBillingEnabled.fulfilled(billingEnabled, "seed", undefined));
  }
  return store.dispatch as AppDispatch;
}

const invite = (dispatch: AppDispatch, emails: string[]) =>
  dispatch(inviteTeam({ emails, role: OrganizationRole.MEMBER })).unwrap();

beforeEach(() => {
  mocks.invite.mockReset();
  mocks.authConfig.mockReset();
});

describe("inviteTeam at the member cap", () => {
  it("points the owner at seats, like the members page", async () => {
    mocks.invite.mockResolvedValueOnce({}).mockRejectedValue(memberLimitRefusal());

    const outcomes = await invite(makeStore("OWNER", true), ["a@acme.test", "b@acme.test"]);

    expect(outcomes).toEqual([
      { email: "a@acme.test", error: null },
      {
        email: "b@acme.test",
        error:
          "The organization is full. Pending invitations count too. Add seats to invite more people.",
      },
    ]);
  });

  it("sends an admin to the owner", async () => {
    mocks.invite.mockRejectedValue(memberLimitRefusal());

    const outcomes = await invite(makeStore("ADMIN", true), ["a@acme.test", "b@acme.test"]);

    expect(outcomes.map((outcome) => outcome.error)).toEqual([
      "The organization is full. Ask your organization owner to add seats.",
      "The organization is full. Ask your organization owner to add seats.",
    ]);
  });

  it("names no seats on a deployment without billing", async () => {
    mocks.invite.mockRejectedValue(memberLimitRefusal());

    const outcomes = await invite(makeStore("OWNER", false), ["a@acme.test"]);

    expect(outcomes[0].error).toBe("The organization is full.");
  });

  it("asks the deployment once when billing is not known yet", async () => {
    mocks.authConfig.mockResolvedValue({ billingEnabled: true });
    mocks.invite.mockRejectedValue(memberLimitRefusal());

    const outcomes = await invite(makeStore("OWNER", null), ["a@acme.test", "b@acme.test"]);

    expect(mocks.authConfig).toHaveBeenCalledTimes(1);
    expect(outcomes[1].error).toBe(
      "The organization is full. Pending invitations count too. Add seats to invite more people.",
    );
  });

  it("waits for a probe already in flight instead of wording the refusal blind", async () => {
    // The probe answer is cached per module, so this case starts from fresh ones.
    vi.resetModules();
    const slice = await import("@/features/billing/store/billingSlice");
    const thunks = await import("@/features/billing/store/billingThunks");
    const onboarding = await import("@/features/onboarding/store/onboardingSetupThunks");
    let answer: (config: { billingEnabled: boolean }) => void = () => {};
    mocks.authConfig.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    mocks.invite.mockRejectedValue(memberLimitRefusal());
    const store = configureStore({
      reducer: {
        auth: () => ({ currentOrganizationId: "org", currentOrganizationRole: "OWNER" }),
        billing: slice.billingReducer,
      },
    });

    const dispatch = store.dispatch as AppDispatch;
    void dispatch(thunks.fetchBillingEnabled());
    expect(store.getState().billing.enabledStatus).toBe("loading");
    const outcomes = dispatch(
      onboarding.inviteTeam({ emails: ["a@acme.test"], role: OrganizationRole.MEMBER }),
    ).unwrap();
    answer({ billingEnabled: true });

    expect((await outcomes)[0].error).toBe(
      "The organization is full. Pending invitations count too. Add seats to invite more people.",
    );
    expect(mocks.authConfig).toHaveBeenCalledTimes(1);
  });

  it("words any other refusal through the shared messages", async () => {
    mocks.invite.mockRejectedValue(
      new ConnectError("This address is already a member", Code.AlreadyExists),
    );

    const outcomes = await invite(makeStore("OWNER", true), ["a@acme.test"]);

    expect(outcomes[0].error).toBe("This item already exists.");
  });
});
