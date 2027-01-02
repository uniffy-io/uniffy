import { Code, ConnectError } from "@connectrpc/connect";
import { beforeAll, afterAll, describe, expect, it, vi } from "vitest";
import type { SerializedRecurrence } from "@features/calendar/calendarSerializer";
import {
  NO_RULE,
  editedDaysLost,
  questionBefore,
  type EditedDays,
  type RuleChange,
} from "@features/calendar/ruleQuestion";

vi.mock("@core/datetimePrefs", () => ({
  getEffectiveTimeZone: () => "Europe/Sofia",
  getWeekStartsOn: () => 1,
}));

beforeAll(() => vi.useFakeTimers({ now: new Date("2027-01-10T09:00:00Z") }));
afterAll(() => vi.useRealTimers());

const weekly: SerializedRecurrence = {
  pattern: "WEEKLY",
  interval: 1,
  daysOfWeek: ["monday", "thursday"],
};
const onMondays = { ...weekly, daysOfWeek: ["monday"] };
const at = (day: string) => `2027-01-${day}T08:00:00.000Z`;

/** A series on Mondays and Thursdays since January 4, opened on January 18. */
function change(to: SerializedRecurrence | undefined, init: Partial<RuleChange> = {}): RuleChange {
  const from = init.from ?? weekly;
  return {
    series: {
      startTime: at("04"),
      endTime: "2027-01-04T09:00:00Z",
      timezone: "Europe/Sofia",
      isAllDay: false,
    },
    whole: { rule: from, firstKey: "2027-01-04" },
    days: { firstKey: "2027-01-04", openKey: "2027-01-18", zone: "Europe/Sofia" },
    from,
    to,
    moved: 0,
    ...init,
  };
}
const following = {
  days: { firstKey: "2027-01-18", openKey: "2027-01-18", zone: "Europe/Sofia" },
};
const nothingLost: EditedDays = { firstStart: at("04"), removedStarts: [] };
const without = (...days: string[]): EditedDays => ({
  ...nothingLost,
  removedStarts: days.map(at),
});

describe("the question before a new rule", () => {
  const ask = (next: SerializedRecurrence | undefined, edited = nothingLost, init = {}) =>
    questionBefore(change(next, init), edited);

  it("does not come when no edited event goes and the end stays", () => {
    expect(ask(onMondays)).toBeUndefined();
    expect(ask({ ...weekly, interval: 2 })).toBeUndefined();
    expect(ask({ ...weekly, endDate: "2027-06-30T20:59:00Z" })).toBeUndefined();
  });

  it("names an edited event the rule leaves out", () => {
    expect(ask(onMondays, without("14"))).toEqual({
      title: "Remove an edited event?",
      message:
        "The event on Thu, Jan 14, 2027 was edited on its own. It is not in the new rule and is removed.",
      confirmLabel: "Remove event",
    });
  });

  it("names a few of many and counts the rest", () => {
    expect(ask(onMondays, without("07", "14", "21", "28"))?.message).toMatch(
      /^4 events .*Jan 7, 2027; .*Jan 21, 2027 and 1 more\.$/,
    );
  });

  it("names the event that stays, which can be one that was moved", () => {
    expect(ask(undefined)?.message).toBe(
      "Only Mon, Jan 4, 2027 stays and all other days are removed.",
    );
    expect(ask(undefined, { ...nothingLost, firstStart: at("06") })?.message).toContain(
      "Only Wed, Jan 6, 2027 stays",
    );
  });

  it("asks before the last other event goes", () => {
    const once = { from: { ...onMondays, maxOccurrences: 1 } };
    expect(ask(undefined, nothingLost, once)).toBeUndefined();
    expect(ask(undefined, without("11"), once)).toBeDefined();
  });

  it("adds an edited event that goes before the new end", () => {
    const shorter = { ...onMondays, maxOccurrences: 2 };
    const ends = "Mon, Jan 11, 2027 becomes the last day and all later days are removed.";
    expect(ask(shorter, without("14"))?.message).toBe(ends);
    expect(ask(shorter, without("07", "14"))).toEqual({
      title: "End the series earlier?",
      message: `${ends} The event on Thu, Jan 7, 2027 was edited on its own. It is not in the new rule and is removed.`,
      confirmLabel: "Remove later days",
    });
  });

  it("names the last day where the same edit moves it", () => {
    const shorter = { ...onMondays, maxOccurrences: 2 };
    expect(ask(shorter, nothingLost, { moved: 1 })?.message).toContain("Tue, Jan 12, 2027 becomes");
    expect(ask(undefined, nothingLost, { moved: 1 })?.message).toContain("Only Tue, Jan 5, 2027");
  });

  it("reads an all-day event on its own date", () => {
    const zone = "Pacific/Auckland";
    const startTime = "2027-01-03T11:00:00.000Z";
    const allDay = {
      series: { startTime, endTime: "2027-01-04T10:59:00Z", timezone: zone, isAllDay: true },
      days: { firstKey: "2027-01-04", openKey: "2027-01-18", zone },
    };
    expect(ask(undefined, { firstStart: startTime, removedStarts: [] }, allDay)?.message).toContain(
      "Only Mon, Jan 4, 2027 stays",
    );
  });

  it("speaks of the later days when the earlier ones are another series", () => {
    const edited = { firstStart: at("18"), removedStarts: [] };
    expect(ask(undefined, edited, following)?.message).toBe(
      "Mon, Jan 18, 2027 becomes the last day and all later days are removed.",
    );
  });

  it("says so when the server cannot tell which events go", () => {
    expect(ask(onMondays, { ...without("21"), unsure: true })?.message).toContain(
      "It is removed if it is not in the new rule.",
    );
    expect(ask(onMondays, { ...nothingLost, unsure: true })?.message).toBe(
      "Events that were edited on their own and are not in the new rule are removed.",
    );
  });
});

describe("the edited events a change removes", () => {
  it("are those the server names for a whole series", async () => {
    const ask = vi.fn(async () => without("14"));
    expect(await editedDaysLost(change(onMondays), ask)).toEqual(without("14"));
    await editedDaysLost(change(undefined), ask);
    expect(ask.mock.calls).toEqual([[onMondays], [NO_RULE]]);
  });

  it("are only later ones when the change begins on a later day", async () => {
    const ask = vi
      .fn()
      .mockResolvedValueOnce(without("21", "25"))
      .mockResolvedValueOnce(without("07", "21"));
    const shorter = { ...onMondays, maxOccurrences: 3 };
    expect(await editedDaysLost(change(shorter, following), ask)).toEqual({
      firstStart: at("18"),
      removedStarts: [at("21")],
    });
    expect(ask.mock.calls).toEqual([
      [{ ...weekly, endDate: "2027-01-17T21:59:00.000Z" }],
      [{ ...onMondays, maxOccurrences: 5 }],
    ]);
  });

  it("are not certain when the whole series has no such rule", async () => {
    const fortnight = { ...onMondays, interval: 2 };
    const later = { days: { ...following.days, firstKey: "2027-01-11" } };
    const ask = vi.fn(async () => without("21"));
    expect(await editedDaysLost(change(fortnight, later), ask)).toMatchObject({
      removedStarts: [at("21")],
      unsure: true,
    });
    expect(ask).toHaveBeenCalledTimes(1);
  });

  it("ask the server once when nobody edited a later day", async () => {
    const ask = vi.fn(async () => nothingLost);
    const edited = await editedDaysLost(change(onMondays, following), ask);
    expect(edited.removedStarts).toEqual([]);
    expect(ask).toHaveBeenCalledTimes(1);
  });

  it("are unknown on a server without an answer, and a failure stays one", async () => {
    const refuse = (code: Code) => () => Promise.reject(new ConnectError("HTTP 404", code));
    expect(await editedDaysLost(change(onMondays), refuse(Code.Unimplemented))).toMatchObject({
      removedStarts: [],
      unsure: true,
    });
    await expect(editedDaysLost(change(onMondays), refuse(Code.Unavailable))).rejects.toThrow();
  });
});
