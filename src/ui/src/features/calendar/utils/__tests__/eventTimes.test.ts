import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { instantAtClock, shiftDays } from "@/features/calendar/utils/dateUtils";
import {
  endingAtClock,
  endingOnDay,
  readingZone,
  startingAt,
  startingAtClock,
  startingOnDay,
} from "@/features/calendar/utils/eventTimes";
import { setPreferredTimeZone } from "@/shared/utils/timezone";

const SOFIA = "Europe/Sofia";
const NEW_YORK = "America/New_York";

beforeEach(() => setPreferredTimeZone(SOFIA));
afterEach(() => setPreferredTimeZone(null));

/** "2027-01-25 10:00" on the clock of a zone. */
function at(moment: string, zone = SOFIA): Date {
  const [day, clock] = moment.split(" ");
  return instantAtClock(day, `${clock}:00`, zone);
}

function event(start: string, end: string, isAllDay = false, timezone = SOFIA) {
  return {
    startTime: at(start, timezone).toISOString(),
    endTime: at(end, timezone).toISOString(),
    isAllDay,
    timezone,
  };
}

function times(start: string, end: string, zone = SOFIA) {
  return { startTime: at(start, zone).toISOString(), endTime: at(end, zone).toISOString() };
}

describe("moving the start of an event", () => {
  const meeting = event("2027-01-25 10:00", "2027-01-25 11:00");
  const night = event("2027-01-25 22:00", "2027-01-26 02:00");
  const conference = event("2027-01-25 09:00", "2027-01-27 17:00");

  it("takes the end along", () => {
    expect(startingAt(meeting, at("2027-01-26 14:30"))).toEqual(
      times("2027-01-26 14:30", "2027-01-26 15:30"),
    );
    expect(startingAtClock(meeting, 14, 0)).toEqual(times("2027-01-25 14:00", "2027-01-25 15:00"));
    expect(startingOnDay(meeting, "2027-01-27")).toEqual(
      times("2027-01-27 10:00", "2027-01-27 11:00"),
    );
  });

  it("keeps an event over midnight and one of several days as long as it is", () => {
    expect(startingAtClock(night, 20, 0)).toEqual(times("2027-01-25 20:00", "2027-01-26 00:00"));
    expect(startingOnDay(night, "2027-01-24")).toEqual(
      times("2027-01-24 22:00", "2027-01-25 02:00"),
    );
    expect(startingOnDay(conference, "2027-02-01")).toEqual(
      times("2027-02-01 09:00", "2027-02-03 17:00"),
    );
  });

  it("keeps the real length over the night the clocks change", () => {
    expect(startingOnDay(event("2027-03-26 22:00", "2027-03-27 06:00"), "2027-03-27")).toEqual(
      times("2027-03-27 22:00", "2027-03-28 07:00"),
    );
  });

  it("gives an event that was stored backwards no length instead of a negative one", () => {
    const broken = event("2027-01-25 10:00", "2027-01-24 10:00");
    expect(startingAtClock(broken, 12, 0)).toEqual(times("2027-01-25 12:00", "2027-01-25 12:00"));
  });
});

describe("moving the end of a timed event", () => {
  const evening = event("2027-01-25 20:00", "2027-01-25 21:00");

  it("reads an hour before the start as one of the next day", () => {
    expect(endingAtClock(evening, 22, 30)).toEqual(times("2027-01-25 20:00", "2027-01-25 22:30"));
    expect(endingAtClock(evening, 1, 0)).toEqual(times("2027-01-25 20:00", "2027-01-26 01:00"));
    expect(endingAtClock(evening, 20, 0)).toEqual(times("2027-01-25 20:00", "2027-01-26 20:00"));
  });

  it("brings an event over midnight back to its own day", () => {
    const night = event("2027-01-25 22:00", "2027-01-26 02:00");
    expect(endingAtClock(night, 23, 30)).toEqual(times("2027-01-25 22:00", "2027-01-25 23:30"));
  });

  it("keeps the last day of an event longer than a day", () => {
    const conference = event("2027-01-25 09:00", "2027-01-27 17:00");
    expect(endingAtClock(conference, 18, 0)).toEqual(times("2027-01-25 09:00", "2027-01-27 18:00"));
  });
});

describe("whole days", () => {
  const trip = event("2027-03-26 00:00", "2027-03-27 23:59", true);

  it("moves both dates by the same number of days over a change of the clocks", () => {
    expect(startingOnDay(trip, "2027-03-27")).toEqual(
      times("2027-03-27 00:00", "2027-03-28 23:59"),
    );
  });

  it("moves one end alone and never puts the end before the start", () => {
    expect(endingOnDay(trip, "2027-03-29")).toEqual(times("2027-03-26 00:00", "2027-03-29 23:59"));
    expect(startingAtClock(trip, 9, 0)).toEqual(times("2027-03-26 09:00", "2027-03-27 23:59"));
    const day = event("2027-03-26 09:00", "2027-03-26 17:00", true);
    expect(endingAtClock(day, 8, 0)).toEqual(times("2027-03-26 09:00", "2027-03-26 09:30"));
    expect(startingAtClock(day, 18, 0)).toEqual(times("2027-03-26 18:00", "2027-03-26 18:30"));
  });

  it.each([SOFIA, NEW_YORK, "Asia/Tokyo"])(
    "reads its dates the same for a viewer in %s",
    (zone) => {
      setPreferredTimeZone(zone);
      const holiday = event("2027-03-05 00:00", "2027-03-06 00:00", true, "UTC");
      expect(readingZone(holiday)).toBe("UTC");
      expect(startingOnDay(holiday, "2027-03-20")).toEqual(
        times("2027-03-20 00:00", "2027-03-21 00:00", "UTC"),
      );
    },
  );

  it("reads a timed event on the clock of the viewer", () => {
    setPreferredTimeZone(NEW_YORK);
    const late = event("2027-01-25 01:00", "2027-01-25 02:00");
    expect(startingOnDay(late, "2027-01-25")).toEqual(
      times("2027-01-25 18:00", "2027-01-25 19:00", NEW_YORK),
    );
  });
});

describe("shiftDays", () => {
  it("keeps the clock time over a change of the clocks", () => {
    expect(shiftDays(at("2027-03-27 09:00"), 1, SOFIA)).toEqual(at("2027-03-28 09:00"));
    expect(shiftDays(at("2027-10-30 09:00"), 1, SOFIA)).toEqual(at("2027-10-31 09:00"));
  });
});
