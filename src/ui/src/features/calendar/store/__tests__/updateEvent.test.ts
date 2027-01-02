import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { create } from "@bufbuild/protobuf";
import { TimestampSchema, timestampDate } from "@bufbuild/protobuf/wkt";
import {
  CalendarEventSchema,
  DayOfWeek,
  RecurrencePattern,
} from "@uniffy/proto/cal/v1/calendar_pb";
import { calendarApi } from "@/features/calendar/api/calendarApi";
import { fetchFirstDay, updateEvent } from "@/features/calendar/store/calendarThunks";
import type { RootState } from "@/app/store";

vi.mock("@/features/calendar/api/calendarApi", () => ({
  calendarApi: { getEvent: vi.fn(), updateEvent: vi.fn() },
}));

const at = (iso: string) =>
  create(TimestampSchema, { seconds: BigInt(Date.parse(iso) / 1000), nanos: 0 });

const series = create(CalendarEventSchema, {
  id: "series",
  startTime: at("2027-01-11T08:00:00Z"),
  endTime: at("2027-01-11T09:00:00Z"),
  timezone: "Europe/Sofia",
  isRecurring: true,
  recurrence: {
    pattern: RecurrencePattern.WEEKLY,
    interval: 1,
    daysOfWeek: [DayOfWeek.MONDAY],
  },
});

const state = () =>
  ({
    auth: { currentOrganizationId: "org" },
    calendarUi: { currentDate: "2027-01-25" },
  }) as RootState;

/** Saves an edit made on the event of January 25 and returns what the server gets. */
async function sent(edit: Partial<Parameters<typeof updateEvent>[0]>) {
  await updateEvent({
    eventId: "series__occurrence__2027-01-25",
    occurrenceDate: "2027-01-25",
    ...edit,
  })(vi.fn(), state, undefined);
  const [request] = vi.mocked(calendarApi.updateEvent).mock.calls[0];
  const iso = (time: typeof request.startTime) =>
    time && timestampDate(time as Parameters<typeof timestampDate>[0]).toISOString();
  return { ...request, startTime: iso(request.startTime), endTime: iso(request.endTime) };
}

beforeEach(() => {
  vi.mocked(calendarApi.getEvent).mockResolvedValue({ event: series } as never);
  vi.mocked(calendarApi.updateEvent).mockResolvedValue({ event: series } as never);
});
afterEach(() => vi.clearAllMocks());

const nextDay = { startTime: "2027-01-26T12:00:00Z", endTime: "2027-01-26T13:00:00Z" };

describe("saving a new time on a later day of a series", () => {
  it("moves the first day of the series when every event is meant", async () => {
    const request = await sent({ ...nextDay, recurrenceEditScope: "all_events" });
    expect(calendarApi.getEvent).toHaveBeenCalledWith({ eventId: "series", organizationId: "org" });
    expect(request).toMatchObject({
      startTime: "2027-01-12T12:00:00.000Z",
      endTime: "2027-01-12T13:00:00.000Z",
      recurrence: { pattern: RecurrencePattern.WEEKLY, daysOfWeek: [DayOfWeek.TUESDAY] },
    });
  });

  it("writes the day itself when only that one is meant", async () => {
    const request = await sent({ ...nextDay, recurrenceEditScope: "this_event" });
    expect(calendarApi.getEvent).not.toHaveBeenCalled();
    expect(request).toMatchObject({
      startTime: "2027-01-26T12:00:00.000Z",
      occurrenceDate: "2027-01-25",
      recurrence: undefined,
    });
  });

  it("changes nothing when the series cannot be read", async () => {
    vi.mocked(calendarApi.getEvent).mockRejectedValue(new Error("offline"));
    const result = await updateEvent({
      eventId: "series__occurrence__2027-01-25",
      occurrenceDate: "2027-01-25",
      recurrenceEditScope: "all_events",
      ...nextDay,
    })(vi.fn(), state, undefined);
    expect(updateEvent.rejected.match(result)).toBe(true);
    expect(calendarApi.updateEvent).not.toHaveBeenCalled();
  });

  it("does not read the series for an edit without a time", async () => {
    await sent({ title: "Retro", recurrenceEditScope: "all_events" });
    expect(calendarApi.getEvent).not.toHaveBeenCalled();
  });
});

describe("the first day of a series", () => {
  it("is read from the series on the clock of the event", async () => {
    const early = { ...series, startTime: at("2027-01-10T23:00:00Z") };
    vi.mocked(calendarApi.getEvent).mockResolvedValue({ event: early } as never);
    const result = await fetchFirstDay("series__occurrence__2027-01-25")(vi.fn(), state, undefined);
    expect(calendarApi.getEvent).toHaveBeenCalledWith({ eventId: "series", organizationId: "org" });
    expect(result.payload).toBe("2027-01-11");
  });
});
