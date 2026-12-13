import { describe, expect, it } from "vitest";
import {
  activationReducer,
  hasCheckoutParams,
  initialActivation,
  isActivating,
  readCheckoutReturn,
  withoutCheckoutParams,
  type ActivationEvent,
  type ActivationPhase,
} from "@/features/billing/utils/checkoutReturn";

const SESSION = "cs_test_a1B2c3D4e5F6g7H8";
const ORG = "0193e6a0-0000-7000-8000-000000000001";
const OTHER_ORG = "0193e6a0-0000-7000-8000-000000000002";

const params = (query: string) => new URLSearchParams(query);

const run = (start: ActivationPhase, events: ActivationEvent[]) =>
  events.reduce(activationReducer, start);

const success = (sessionId: string | null, organizationId: string | null = null) =>
  ({ kind: "success", sessionId, organizationId }) as const;

describe("readCheckoutReturn", () => {
  it("reads a successful return with its session and organization", () => {
    expect(readCheckoutReturn(params(`checkout=success&org=${ORG}&session_id=${SESSION}`))).toEqual(
      success(SESSION, ORG),
    );
  });

  it("reads a return address that names no organization", () => {
    expect(readCheckoutReturn(params(`checkout=success&session_id=${SESSION}`))).toEqual(
      success(SESSION),
    );
  });

  it("drops a session id Stripe did not fill in", () => {
    expect(readCheckoutReturn(params("checkout=success&session_id={CHECKOUT_SESSION_ID}"))).toEqual(
      success(null),
    );
    expect(readCheckoutReturn(params("checkout=success"))).toEqual(success(null));
  });

  it("reads a canceled checkout", () => {
    expect(readCheckoutReturn(params("checkout=cancel"))).toEqual({ kind: "cancel" });
  });

  it("ignores an ordinary visit or an unknown outcome", () => {
    expect(readCheckoutReturn(params(""))).toBeNull();
    expect(readCheckoutReturn(params("checkout=maybe"))).toBeNull();
  });
});

describe("return parameters", () => {
  it("removes only the checkout parameters", () => {
    const query = params(`tab=1&checkout=success&org=${ORG}&session_id=${SESSION}`);
    expect(hasCheckoutParams(query)).toBe(true);
    const cleared = withoutCheckoutParams(query);
    expect(cleared.toString()).toBe("tab=1");
    expect(hasCheckoutParams(cleared)).toBe(false);
    expect(query.has("checkout")).toBe(true);
  });
});

describe("initialActivation", () => {
  it("confirms when the owner returns with a session", () => {
    expect(initialActivation(success(SESSION), true, ORG)).toBe("confirming");
    expect(initialActivation(success(SESSION, ORG), true, ORG)).toBe("confirming");
  });

  it("only waits when the caller cannot confirm or has no session", () => {
    expect(initialActivation(success(SESSION), false, ORG)).toBe("waiting");
    expect(initialActivation(success(null), true, ORG)).toBe("waiting");
  });

  it("neither confirms nor waits when the payment belongs to another organization", () => {
    expect(initialActivation(success(SESSION, OTHER_ORG), true, ORG)).toBe("other_organization");
    expect(initialActivation(success(null, OTHER_ORG), false, ORG)).toBe("other_organization");
    expect(isActivating("other_organization")).toBe(false);
    expect(run("other_organization", [{ type: "polled", status: "active" }])).toBe(
      "other_organization",
    );
  });

  it("stays idle on a cancel or an ordinary visit", () => {
    expect(initialActivation({ kind: "cancel" }, true, ORG)).toBe("idle");
    expect(initialActivation(null, true, ORG)).toBe("idle");
  });
});

describe("activationReducer", () => {
  it("finishes when the confirm call already applied the plan", () => {
    expect(run("confirming", [{ type: "confirmed", status: "active" }])).toBe("active");
  });

  it("polls after a confirm that Stripe has not settled yet", () => {
    expect(run("confirming", [{ type: "confirmed", status: "incomplete" }])).toBe("waiting");
  });

  it("polls after a confirm call that failed", () => {
    expect(run("confirming", [{ type: "confirmed", status: null }])).toBe("waiting");
  });

  it("finishes on the first poll that sees an active plan", () => {
    expect(
      run("waiting", [
        { type: "polled", status: "none" },
        { type: "polled", status: "incomplete" },
        { type: "polled", status: "active" },
      ]),
    ).toBe("active");
  });

  it("counts a trialing subscription as active", () => {
    expect(run("waiting", [{ type: "polled", status: "trialing" }])).toBe("active");
  });

  it("gives up after the wait runs out", () => {
    expect(run("waiting", [{ type: "polled", status: "none" }, { type: "timed_out" }])).toBe(
      "timed_out",
    );
    expect(run("confirming", [{ type: "timed_out" }])).toBe("timed_out");
  });

  it("ignores events once the activation ended", () => {
    expect(run("active", [{ type: "timed_out" }])).toBe("active");
    expect(run("timed_out", [{ type: "polled", status: "active" }])).toBe("timed_out");
    expect(run("idle", [{ type: "polled", status: "active" }])).toBe("idle");
  });

  it("ignores a late confirm answer once polling took over", () => {
    expect(run("waiting", [{ type: "confirmed", status: "active" }])).toBe("waiting");
  });

  it("reports which phases still wait", () => {
    expect(isActivating("confirming")).toBe(true);
    expect(isActivating("waiting")).toBe(true);
    expect(isActivating("active")).toBe(false);
    expect(isActivating("timed_out")).toBe(false);
    expect(isActivating("idle")).toBe(false);
  });
});
