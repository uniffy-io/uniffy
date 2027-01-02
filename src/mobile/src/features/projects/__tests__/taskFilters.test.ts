import { describe, expect, it } from "vitest";
import { hasNumber } from "@features/projects/taskFilters";

describe("hasNumber", () => {
  it.each(["26", "#26", "mob-26", "2", "mob-2"])("finds task 26 by %s", (needle) =>
    expect(hasNumber({ number: 26 }, needle)).toBe(true),
  );

  it.each(["6", "mob-", "mob 26", "27", "design"])("does not find it by %s", (needle) =>
    expect(hasNumber({ number: 26 }, needle)).toBe(false),
  );
});
