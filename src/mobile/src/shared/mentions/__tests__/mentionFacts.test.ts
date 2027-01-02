import { describe, expect, it } from "vitest";
import {
  isMentionOver,
  mentionDetails,
  mentionFact,
  mentionName,
  mentionRoute,
  nextMentionChange,
} from "@shared/mentions/mentionFacts";
import { mentionFields } from "@shared/mentions/mentionState";
import type { MentionState } from "@shared/mentions/mentionState";

const urn = (type: string, id = "x1") => `urn:uniffy:content:${type}:${id}`;
const live = (fields: Partial<MentionState>): MentionState => ({
  availability: "available",
  ...fields,
});
const NOW = Date.parse("2027-01-12T09:30:00Z");
const factOf = (type: string, fields: Partial<MentionState>, now = NOW) =>
  mentionFact(urn(type), live(fields), now);

describe("mentionName", () => {
  it("takes the name of now and keeps the stored one where there is none", () => {
    expect(mentionName(urn("NOTE"), "Old", live({ title: "New " }))).toBe("New");
    expect(mentionName(urn("NOTE"), "Old", undefined)).toBe("Old");
    expect(mentionName(urn("NOTE"), "Old", { availability: "restricted" })).toBe("Old");
    expect(mentionName(urn("NOTE"), "Old", { availability: "unavailable" })).toBe("Old");
  });

  it("never tells the name of a deleted item", () => {
    const gone: MentionState = { availability: "deleted" };
    expect(mentionName(urn("NOTE"), "Old", gone)).toBe("Deleted note");
    expect(mentionName(urn("CALENDAR_EVENT"), "Old", gone)).toBe("Deleted event");
    expect(mentionName(urn("CHAT_MESSAGE"), "Old", gone)).toBe("Deleted message");
  });

  it("names a task by its key and cuts the text of a message", () => {
    expect(
      mentionName(urn("TASK"), "", live({ title: "Sign in", projectSlug: "mob", taskNumber: 26 })),
    ).toBe("MOB-26 Sign in");
    expect(mentionName(urn("CHAT_MESSAGE"), "", live({ title: "word ".repeat(40) }))).toMatch(
      /^.{55,60}\.\.\.$/,
    );
  });
});

describe("mentionFact", () => {
  it("is one short fact for each type", () => {
    expect(factOf("TASK", { statusLabel: "In Progress" })).toBe("In Progress");
    expect(factOf("PROJECT", { completedTasks: 1, totalTasks: 3 })).toBe("33%");
    expect(factOf("PROJECT", {})).toBeUndefined();
    expect(factOf("FILE", { title: "Budget", mimeType: "application/pdf" })).toBe("PDF");
    expect(factOf("FILE", { title: "Budget.pdf", mimeType: "application/pdf" })).toBeUndefined();
    expect(factOf("FOLDER", { fileCount: 1, folderCount: 0 })).toBe("1 item");
    expect(factOf("FOLDER", { fileCount: 0, folderCount: 0 })).toBe("Empty");
    expect(factOf("NOTE", { nodeType: "FOLDER", childCount: 4 })).toBe("4 items");
    expect(factOf("NOTE", { nodeType: "NOTE" })).toBeUndefined();
  });

  it("tells the day of an event, and that it goes on", () => {
    const event = { startTime: "2027-01-12T09:00:00Z", endTime: "2027-01-12T10:00:00Z" };
    expect(factOf("CALENDAR_EVENT", event)).toBe("Live");
    expect(factOf("CALENDAR_EVENT", event, NOW + 3_600_000)).toMatch(/12/);
    expect(factOf("CALENDAR_EVENT", { ...event, eventStatus: "CANCELLED" })).toBe("Cancelled");
    const change = (now: number) => nextMentionChange(urn("CALENDAR_EVENT"), live(event), now);
    expect(change(NOW)).toBe(Date.parse(event.endTime));
    expect(change(NOW + 3_600_000)).toBeNull();
  });

  it("keeps the date of an all-day event in the zone it was made in", () => {
    const day = (timeZone: string) =>
      factOf("CALENDAR_EVENT", {
        isAllDay: true,
        timeZone,
        startTime: "2027-03-09T15:00:00Z",
        endTime: "2027-03-10T15:00:00Z",
      });
    expect(day("Asia/Tokyo")).toMatch(/10/);
    expect(day("Not/AZone")).toBeTruthy();
  });

  it("says nothing about an item that is not open", () => {
    expect(mentionFact(urn("TASK"), { availability: "restricted", statusLabel: "Done" }, NOW)).toBe(
      undefined,
    );
  });
});

it("strikes out what is done or called off", () => {
  expect(isMentionOver(urn("TASK"), live({ status: "status_done" }))).toBe(true);
  expect(isMentionOver(urn("TASK"), live({ status: "status_todo" }))).toBe(false);
  expect(isMentionOver(urn("CALENDAR_EVENT"), live({ eventStatus: "CANCELLED" }))).toBe(true);
  expect(isMentionOver(urn("PROJECT"), live({ status: "completed" }))).toBe(false);
});

it("tells the facts of a sheet, one line each", () => {
  const room = live({ capacity: 8, floor: "3", building: "Sofia HQ", amenities: "video, tv" });
  expect(mentionDetails(urn("ROOM"), room, NOW)).toEqual([
    "Room, 8 seats",
    "Floor 3, Sofia HQ",
    "Video, TV",
  ]);
  expect(
    mentionDetails(urn("CHAT"), live({ channelType: "PRIVATE", memberCount: 1 }), NOW),
  ).toEqual(["Private channel, 1 person"]);
  const closed: MentionState = { availability: "restricted", request: { state: "pending" } };
  expect(mentionDetails(urn("NOTE"), closed, NOW)).toEqual(["Note", "You asked for access"]);
});

describe("mentionRoute", () => {
  it("opens every type that has a screen", () => {
    const day = "s1__occurrence__2027-01-19";
    expect(mentionRoute(urn("CALENDAR_EVENT", day), live({}))).toBe(`/calendar/${day}`);
    expect(mentionRoute(urn("TASK"), undefined)).toBe("/projects/task/x1");
    expect(mentionRoute(urn("FOLDER"), undefined)).toBe("/files/folder/x1");
    expect(mentionRoute(urn("NOTE"), live({ nodeType: "FOLDER" }))).toBe("/notes/folder/x1");
    expect(mentionRoute(urn("CHAT_MESSAGE"), live({ channelId: "c1" }))).toBe(
      "/chat/c1?message=x1",
    );
    for (const type of ["ROOM", "USER", "TEAM", "AGENT"]) {
      expect(mentionRoute(urn(type), live({}))).toBeNull();
    }
  });

  it("opens nothing that is closed or gone", () => {
    for (const availability of ["restricted", "deleted", "unavailable"] as const) {
      expect(mentionRoute(urn("NOTE"), { availability })).toBeNull();
    }
  });
});

it("reads an empty value of the server as a fact that is gone", () => {
  expect(mentionFields({ due_date: "", status: "status_done", unknown: "1" })).toEqual({
    dueDate: undefined,
    status: "status_done",
  });
});
