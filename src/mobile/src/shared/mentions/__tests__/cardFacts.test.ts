import { describe, expect, it } from "vitest";
import {
  cardFacts,
  cardLines,
  cardTitle,
  eventCall,
  hasCard,
  hasCover,
} from "@shared/mentions/cardFacts";
import type { CardFact } from "@shared/mentions/cardFacts";
import type { MentionState } from "@shared/mentions/mentionState";

const urn = (type: string, id = "x1") => `urn:uniffy:content:${type}:${id}`;
const live = (fields: Partial<MentionState>): MentionState => ({
  availability: "available",
  ...fields,
});
const NOW = Date.parse("2027-01-12T09:30:00Z");
const words = ({ lead, text }: CardFact) => `${lead?.text ?? ""}${text}`;
const linesOf = (type: string, fields: Partial<MentionState>, now = NOW) =>
  cardFacts(urn(type), live(fields), now).map(words);

describe("hasCard", () => {
  it("has one for items and none for people", () => {
    for (const type of ["TASK", "CALENDAR_EVENT", "FILE", "CHAT_MESSAGE", "CALL", "ROOM"]) {
      expect(hasCard(urn(type))).toBe(true);
    }
    for (const type of ["USER", "TEAM", "AGENT", "CALENDAR"])
      expect(hasCard(urn(type))).toBe(false);
    expect(hasCard("urn:uniffy:broadcast:here")).toBe(false);
  });
});

it("knows from the stored name that a file has a picture", () => {
  expect(hasCover(urn("FILE"), "Plan.PNG")).toBe(true);
  expect(hasCover(urn("FILE"), "offer.pdf")).toBe(true);
  expect(hasCover(urn("FILE"), "budget.csv")).toBe(false);
  expect(hasCover(urn("FILE"), "Plan")).toBe(false);
  expect(hasCover(urn("NOTE"), "About cat.png")).toBe(false);
});

describe("cardTitle", () => {
  it("has more of a message than the sentence, and never the name of a deleted item", () => {
    const text = "word ".repeat(40).trim();
    expect(cardTitle(urn("CHAT_MESSAGE"), "", live({ title: "word", description: text }))).toBe(
      text,
    );
    expect(cardTitle(urn("NOTE"), "Salaries", { availability: "deleted" })).toBe("Deleted note");
    expect(cardTitle(urn("NOTE"), "Stored", undefined)).toBe("Stored");
  });
});

describe("cardFacts", () => {
  it("never has more lines than the card keeps free", () => {
    const everything = live({
      parentLabel: "Parent",
      statusLabel: "To do",
      priorityLabel: "High",
      dueDate: "2027-02-01",
      assigneeName: "Alice",
      projectName: "Mobile",
      completedTasks: 1,
      totalTasks: 2,
      startTime: "2027-01-12T09:00:00Z",
      endTime: "2027-01-12T10:00:00Z",
      callStartedAt: "2027-01-12T09:00:00Z",
      location: "Vitosha",
      amenities: "video, tv",
      capacity: 8,
      floor: "3",
      usageCount: 2,
      description: "Words",
      channelType: "PUBLIC",
      memberCount: 3,
    });
    const states: (MentionState | undefined)[] = [
      everything,
      undefined,
      { availability: "deleted" },
      { availability: "unavailable" },
      { availability: "restricted", request: { state: "denied", askAgainAt: 1_800_000_000 } },
    ];
    const types = "CALENDAR_EVENT CALL CHAT CHAT_MESSAGE FILE FOLDER NOTE PROJECT ROOM TAG TASK";
    for (const type of types.split(" ")) {
      for (const state of states) {
        expect(cardFacts(urn(type), state, NOW).length).toBeLessThanOrEqual(cardLines(urn(type)));
      }
      expect(cardFacts(urn(type), everything, NOW)).toHaveLength(cardLines(urn(type)));
    }
  });

  it("tells the state of a task, and that it is late", () => {
    const task = {
      statusLabel: "In progress",
      statusColor: "#694aff",
      priorityLabel: "High",
      dueDate: "2027-01-11",
      assigneeName: "Alice",
      assigneeIds: ["a", "b"],
      completedSubtasks: 1,
      totalSubtasks: 3,
      projectName: "Mobile",
    };
    expect(linesOf("TASK", task)).toEqual([
      "In progress, High priority",
      "Due Jan 11, Alice and 1 more",
      "1 of 3 subtasks, Mobile",
    ]);
    const due = (fields: object) => cardFacts(urn("TASK"), live({ ...task, ...fields }), NOW)[1];
    expect(due({}).lead?.tone).toBe("danger");
    expect(due({ status: "status_done" }).lead).toBeUndefined();
    expect(due({ dueDate: "2027-02-11" }).lead).toBeUndefined();
  });

  it("has the day and the hours of an event on two lines", () => {
    const event = {
      startTime: "2027-01-12T09:00:00Z",
      endTime: "2027-01-12T10:00:00Z",
      location: "Vitosha",
    };
    const [day, time, place] = linesOf("CALENDAR_EVENT", event, NOW + 3_600_000);
    expect(day).toMatch(/^Event, \w{3}, Jan 1\d$/);
    expect(time).toMatch(/^\d+:00( [AP]M)? to \d+:00\s?([AP]M)?$/);
    expect(place).toBe("Vitosha");
    expect(linesOf("CALENDAR_EVENT", event)[0]).toBe("Live now");
    const since = { ...event, startTime: "2027-01-10T09:00:00Z" };
    expect(linesOf("CALENDAR_EVENT", since)[0]).toMatch(/^Live now, \w{3}, Jan \d+, /);
    expect(linesOf("CALENDAR_EVENT", { ...event, eventStatus: "CANCELLED" })[0]).toMatch(
      /^Cancelled, /,
    );
    const days = { isAllDay: true, timeZone: "UTC", startTime: "2027-01-12T00:00:00Z" };
    expect(linesOf("CALENDAR_EVENT", { ...days, endTime: "2027-01-13T00:00:00Z" })).toEqual([
      "Event, Tue, Jan 12",
      "All day",
    ]);
    expect(linesOf("CALENDAR_EVENT", { ...days, endTime: "2027-01-14T00:00:00Z" })[0]).toBe(
      "Event, Tue, Jan 12 to Wed, Jan 13",
    );
  });

  it("shows how a note begins, without its title", () => {
    const note = { title: "Voice", description: "Voice\n\nWe write short.", parentLabel: "Brand" };
    expect(linesOf("NOTE", note)).toEqual(["Note, Brand", "We write short."]);
  });

  it("has a bar for a project with tasks", () => {
    const project = live({ completedTasks: 1, totalTasks: 4 });
    expect(cardFacts(urn("PROJECT"), project, NOW)[1].percent).toBe(25);
    expect(linesOf("PROJECT", {})).toEqual(["Project"]);
  });
});

describe("eventCall", () => {
  const event = { startTime: "2027-01-12T09:00:00Z", endTime: "2027-01-12T10:00:00Z" };
  const call = (fields: Partial<MentionState>, now = NOW) =>
    eventCall(urn("CALENDAR_EVENT"), live({ ...event, ...fields }), now);

  it("prefers the channel and ends with the event", () => {
    const both = { channelId: "c1", meetingUrl: "https://meet.example.com/1" };
    expect(call(both)).toEqual({ channelId: "c1" });
    expect(call({ meetingUrl: both.meetingUrl })).toEqual({ url: both.meetingUrl });
    expect(call({})).toBeNull();
    expect(call({ meetingUrl: "zoommtg://join?confno=1" })).toBeNull();
    expect(call(both, NOW + 3_600_000)).toBeNull();
    expect(call({ ...both, eventStatus: "CANCELLED" })).toBeNull();
    expect(eventCall(urn("CHAT_MESSAGE"), live({ channelId: "c1" }), NOW)).toBeNull();
  });
});

it("names the building of a room once", () => {
  const room = { capacity: 14, floor: "0", building: "Sofia HQ", amenities: "phone" };
  expect(linesOf("ROOM", { ...room, location: "Sofia HQ, behind reception" })[1]).toBe(
    "Sofia HQ, behind reception",
  );
  expect(linesOf("ROOM", { ...room, location: "Near the lift" })[1]).toBe(
    "Floor 0, Sofia HQ, Near the lift",
  );
});
