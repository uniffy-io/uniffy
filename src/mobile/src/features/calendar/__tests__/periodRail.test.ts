import { describe, expect, it } from "vitest";
import {
  buildRailItems,
  monthTitle,
  railAccessibilityLabel,
  railAnchorKey,
  railKeyFor,
  railPlace,
  railStartIndex,
  resolveRailSelection,
} from "@features/calendar/periodRail";
import type { RailUnit } from "@features/calendar/periodRail";

const today = new Date(2026, 11, 31);
const rail = (unit: RailUnit) =>
  buildRailItems({
    unit,
    anchorKey: railAnchorKey(unit, today, 1),
    today,
    weekStartsOn: 1,
    place: 50,
  });
const itemOf = (unit: RailUnit, date: Date) =>
  rail(unit).find((item) => item.key === railKeyFor(unit, date, 1))!;

describe("period rail", () => {
  it("names a day, a week and a month in two lines", () => {
    expect(itemOf("day", today)).toMatchObject({ caption: "Thu", primary: "31", isToday: true });
    expect(itemOf("week", today)).toMatchObject({ caption: "Dec", primary: "28 to 3" });
    expect(itemOf("month", today)).toMatchObject({ caption: "2026", primary: "Dec" });
  });

  it("marks the start of a month between days only", () => {
    expect(itemOf("day", new Date(2027, 0, 1)).marker).toBe("Jan");
    expect(itemOf("day", new Date(2027, 0, 2)).marker).toBeUndefined();
    expect(rail("week").some((item) => item.marker)).toBe(false);
  });

  it("lays the pills out without gaps", () => {
    let end = 0;
    for (const item of rail("day")) {
      expect(item.offset).toBe(end);
      end += item.width;
    }
  });

  it.each([
    [204, "week", 3],
    [214, "week", 3],
    [240, "week", 3],
    [198, "day", 4],
    [278, "month", 5],
  ] as const)("fills a rail of %d with whole %s pills", (width, unit, count) => {
    const place = railPlace(unit, 1, width);
    expect(Math.floor((width + 4) / place)).toBe(count);
    expect(width + 4 - count * place).toBeLessThan(count);
  });

  it("gives one pill the whole rail when the text is large", () => {
    expect(railPlace("week", 1.35, 80)).toBe(84);
  });

  it("starts with the item that puts the chosen one in the middle", () => {
    const items = rail("week");
    const active = items.findIndex((item) => item.key === railKeyFor("week", today, 1));
    expect(railStartIndex(items, active, 146)).toBe(active - 1);
    expect(railStartIndex(items, -1, 146)).toBe(0);
  });

  it("speaks the full period", () => {
    expect(railAccessibilityLabel("week", itemOf("week", today))).toBe("Week of 28 December 2026");
    expect(monthTitle(today)).toBe("December 2026");
  });

  it("keeps the date inside a shorter month", () => {
    const date = resolveRailSelection({
      unit: "month",
      viewMode: "month",
      item: itemOf("month", new Date(2027, 1, 1)),
      current: today,
      today,
      weekStartsOn: 1,
    });
    expect(date).toEqual(new Date(2027, 1, 28));
  });
});
