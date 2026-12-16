import { describe, expect, it } from "vitest";
import {
  accountDeletionGraceOptions,
  graceChoice,
  SERVER_DEFAULT_GRACE,
  type GraceSetting,
} from "@/features/platform/api/accountDeletionGrace";

function setting(fields: Partial<GraceSetting> = {}): GraceSetting {
  return { days: 14, source: "default", serverDefaultDays: 14, ...fields };
}

describe("accountDeletionGraceOptions", () => {
  it("offers the server's own setting first, then the presets up to the maximum", () => {
    const options = accountDeletionGraceOptions(setting());

    expect(options.map((option) => option.value)).toEqual([
      SERVER_DEFAULT_GRACE,
      0,
      1,
      3,
      7,
      14,
      21,
      30,
    ]);
    expect(options[1].label).toBe("No grace period");
    expect(options[2].label).toBe("1 day");
    expect(options[5].label).toBe("14 days");
  });

  it("says what the server's own setting is, even while an operator's value hides it", () => {
    const [serverDefault] = accountDeletionGraceOptions(
      setting({ days: 21, source: "deployment", serverDefaultDays: 3 }),
    );

    expect(serverDefault.label).toBe("Server default (3 days)");
  });

  it("names a server setting of zero days for what it is", () => {
    const [serverDefault] = accountDeletionGraceOptions(
      setting({ days: 0, source: "env", serverDefaultDays: 0 }),
    );

    expect(serverDefault.label).toBe("Server default (no grace period)");
  });

  it("keeps a pinned value outside the presets selectable, in order", () => {
    const options = accountDeletionGraceOptions(setting({ days: 10, source: "deployment" }));

    expect(options.map((option) => option.value).slice(1)).toEqual([0, 1, 3, 7, 10, 14, 21, 30]);
  });

  it("adds no day option for an environment value outside the presets", () => {
    const options = accountDeletionGraceOptions(
      setting({ days: 10, source: "env", serverDefaultDays: 10 }),
    );

    expect(options).toHaveLength(8);
    expect(options[0].label).toBe("Server default (10 days)");
  });

  it("lists the presets before the setting has loaded", () => {
    const options = accountDeletionGraceOptions(undefined);

    expect(options).toHaveLength(8);
    expect(options[0].label).toBe("Server default");
  });
});

describe("graceChoice", () => {
  it("shows the day count an operator pinned", () => {
    expect(graceChoice(setting({ days: 7, source: "deployment" }))).toBe(7);
  });

  it("shows the server's own setting while nobody pinned one", () => {
    expect(graceChoice(setting({ source: "env" }))).toBe(SERVER_DEFAULT_GRACE);
    expect(graceChoice(setting({ source: "default" }))).toBe(SERVER_DEFAULT_GRACE);
  });

  it("shows nothing before the setting has loaded", () => {
    expect(graceChoice(undefined)).toBeUndefined();
  });
});
