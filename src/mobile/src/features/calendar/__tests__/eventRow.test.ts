import { expect, it } from "vitest";
import type { SerializedRecurrence } from "@features/calendar/calendarSerializer";
import { eventRow } from "@features/calendar/eventRow";

const SERIES = "01a2d4e6-8591-7395-8d42-3faea7e6fa30";
const DAY = `${SERIES}__occurrence__2027-01-08`;
const EDITED = "01a2d4e6-9999-7395-8d42-3faea7e6fa30";
const recurrence: SerializedRecurrence = { pattern: "WEEKLY", interval: 1, daysOfWeek: ["friday"] };

const event = (over: Partial<Parameters<typeof eventRow>[1]> = {}) => ({
  id: SERIES,
  recurrence: undefined,
  detailsHidden: false,
  ...over,
});

it("opens the description of a single event live", () => {
  expect(eventRow(SERIES, event())).toEqual({
    rowId: SERIES,
    isSeries: false,
    occurrenceDate: undefined,
    hasLiveDescription: true,
  });
});

it("saves the one of a series, and of a day in it, by a request", () => {
  expect(eventRow(SERIES, event({ recurrence })).hasLiveDescription).toBe(false);
  expect(eventRow(DAY, event({ id: DAY, recurrence }))).toEqual({
    rowId: SERIES,
    isSeries: true,
    occurrenceDate: "2027-01-08",
    hasLiveDescription: false,
  });
});

it("opens a day live once it was edited, since it is a row of its own then", () => {
  expect(eventRow(DAY, event({ id: EDITED }))).toMatchObject({
    rowId: EDITED,
    isSeries: false,
    hasLiveDescription: true,
  });
});

it("opens nothing for an event that is loading or hides its details", () => {
  expect(eventRow(SERIES, undefined).hasLiveDescription).toBe(false);
  expect(eventRow(SERIES, event({ detailsHidden: true })).hasLiveDescription).toBe(false);
});
