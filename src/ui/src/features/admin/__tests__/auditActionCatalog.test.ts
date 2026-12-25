/**
 * Action catalogue helper tests (label + colour + domain inference).
 */

import { describe, expect, it } from "vitest";
import {
  ACTION_GROUPS,
  actionDomain,
  actionDomainColor,
  actionLabel,
} from "@/features/admin/pages/audit/actionCatalog";

describe("actionDomain", () => {
  it("returns the dotted prefix for known actions", () => {
    expect(actionDomain("auth.login_success")).toBe("auth");
    expect(actionDomain("chat_channel.archived")).toBe("chat_channel");
  });

  it("collapses dynamic tool-call actions onto the agent domain", () => {
    expect(actionDomain("agent.tool_call.notes.create_note")).toBe("agent");
  });

  it("returns an empty string for malformed input", () => {
    expect(actionDomain("")).toBe("");
  });
});

describe("actionDomainColor", () => {
  it("maps each known domain onto a non-empty class string", () => {
    expect(actionDomainColor("auth.login_success").length).toBeGreaterThan(0);
    expect(actionDomainColor("note.deleted").length).toBeGreaterThan(0);
    expect(actionDomainColor("agent.tool_call.x")).toEqual(actionDomainColor("agent.created"));
  });

  it("falls back to a muted class for unknown domains", () => {
    const unknown = actionDomainColor("made_up.thing");
    expect(unknown).toMatch(/muted/);
  });
});

describe("actionLabel", () => {
  it("formats a known action with its group label", () => {
    expect(actionLabel("note.deleted")).toBe("Notes: Deleted");
  });

  it("formats dynamic tool-call actions with the tool name", () => {
    expect(actionLabel("agent.tool_call.notes.create_note")).toBe(
      "Agents: Tool call · notes.create_note",
    );
  });

  it("falls back to the raw string for fully unknown actions", () => {
    expect(actionLabel("mystery.event")).toBe("mystery.event");
  });

  it("labels organization lifecycle, deployment and system actions", () => {
    expect(actionLabel("organization.invitation_declined")).toBe(
      "Organizations: Invitation declined",
    );
    expect(actionLabel("organization.member_left")).toBe("Organizations: Member left");
    expect(actionLabel("organization.ownership_transferred")).toBe(
      "Organizations: Ownership transferred",
    );
    expect(actionLabel("deployment.setup_completed")).toBe("Deployment: Setup completed");
    expect(actionLabel("system.org_creation_changed")).toBe(
      "System: Organization creation changed",
    );
  });

  it("labels a hold on an account deletion and its release", () => {
    expect(actionLabel("user.deletion_held")).toBe("Users: Deletion put on hold");
    expect(actionLabel("user.deletion_released")).toBe("Users: Deletion hold released");
  });

  it("labels the plan limits an operator applied to an organization that predates billing", () => {
    expect(actionLabel("billing.caps_backfilled")).toBe("Billing: Plan limits applied");
    expect(actionLabel("system.billing_caps_backfilled")).toBe(
      "System: Billing plan limits applied",
    );
  });

  it("labels operator special terms and published plan terms", () => {
    expect(actionLabel("billing.special_terms_set")).toBe("Billing: Special terms set");
    expect(actionLabel("billing.special_terms_cleared")).toBe("Billing: Special terms ended");
    expect(actionLabel("billing.special_terms_expired")).toBe("Billing: Special terms expired");
    expect(actionLabel("system.billing_special_terms_set")).toBe(
      "System: Billing special terms set",
    );
    expect(actionLabel("system.billing_plan_terms_published")).toBe(
      "System: Billing plan terms published",
    );
  });

  it("labels an owner dropping a change that waited for payment", () => {
    expect(actionLabel("billing.pending_change_discarded")).toBe("Billing: Unpaid change dropped");
    expect(actionLabel("system.billing_pending_change_discarded")).toBe(
      "System: Billing unpaid change dropped",
    );
  });

  it("labels custom prices and price moves", () => {
    expect(actionLabel("billing.custom_price_set")).toBe("Billing: Custom price set");
    expect(actionLabel("billing.price_moved")).toBe("Billing: Moved to current price");
    expect(actionLabel("system.billing_price_moves_queued")).toBe(
      "System: Billing price moves queued",
    );
  });
});

describe("ACTION_GROUPS", () => {
  const values = ACTION_GROUPS.flatMap((group) => group.actions.map((entry) => entry.value));

  it("lists every action once", () => {
    expect(new Set(values).size).toBe(values.length);
  });
});

describe("calendar actions", () => {
  it("labels connected-account and provider-app actions", () => {
    expect(actionLabel("calendar.connection_created")).toBe("Calendars: Account connected");
    expect(actionLabel("calendar.provider_settings_updated")).toBe(
      "Calendars: Provider app updated",
    );
  });
});
