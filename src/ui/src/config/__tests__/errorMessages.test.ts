import { describe, expect, it } from "vitest";
import { friendlyErrorMessage } from "@/config/errorMessages";

describe("friendlyErrorMessage", () => {
  it("shows the task export row cap as the server words it", () => {
    expect(
      friendlyErrorMessage(
        "[invalid_argument] Validation error on 'filter': This export would include 250,000 " +
          "tasks, over the 200,000 limit. Narrow the filter or export fewer projects.",
      ),
    ).toBe(
      "This export would include 250,000 tasks, over the 200,000 limit. " +
        "Narrow the filter or export fewer projects.",
    );
  });

  it("points an operator at both billing routes when billing manages the caps", () => {
    expect(friendlyErrorMessage("billing_caps_managed")).toBe(
      "Billing sets the plan and member cap. Grant a complimentary plan or set special terms on the Billing page instead.",
    );
  });
});
