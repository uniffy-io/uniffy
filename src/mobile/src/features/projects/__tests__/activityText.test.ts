import { describe, expect, it } from "vitest";
import {
  activityPersonIds,
  describeActivity,
  type ActivityLookups,
} from "@features/projects/activityText";
import type { SerializedActivity } from "@features/projects/projectsSerializer";

const look: ActivityLookups = {
  optionLabel: (fieldId, id) =>
    ({ field_status: { status_done: "Done", status_todo: "To Do" }, f1: { o1: "Red" } })[
      fieldId as "field_status" | "f1"
    ]?.[id as never],
  fieldName: (id) => (id === "f1" ? "Colour" : undefined),
  isMultiSelect: () => false,
  personName: (id) => ({ u1: "Ana", u2: "Ben" })[id as "u1" | "u2"],
  taskLabel: (id) => (id === "t9" ? "#9 Login" : undefined),
  sprintName: (id) => (id === "s1" ? "Sprint 5" : undefined),
  typeLabel: (t) => (t === "bug" ? "Bug" : "Task"),
  date: (v) => `D(${v})`,
  minutes: (m) => `${m}m`,
};

function act(action: string, overrides: Partial<SerializedActivity> = {}): SerializedActivity {
  return { id: "a", taskId: "t", actorId: "u1", action, ...overrides };
}

describe("activityPersonIds", () => {
  it("lists every actor and everyone an assignment names, once", () => {
    const activities = [
      act("ASSIGNED", { previousValue: "u2,u3", newValue: "u3,u4" }),
      act("STATUS_CHANGED", { actorId: "u5", previousValue: "status_todo" }),
      act("ASSIGNED", { newValue: "u2" }),
    ];
    const named = new Set(activities.map(({ actorId }) => actorId));
    const personName = (id: string) => {
      named.add(id);
      return id;
    };
    for (const activity of activities) describeActivity(activity, { ...look, personName });

    const ids = activityPersonIds(activities);
    expect(ids).toEqual(["u1", "u2", "u3", "u4", "u5"]);
    expect(ids).toEqual(expect.arrayContaining([...named]));
  });
});

describe("describeActivity", () => {
  it("resolves multiselect options, removed options and cleared values", () => {
    const multi = { ...look, isMultiSelect: () => true };
    expect(
      describeActivity(
        act("FIELD_UPDATED", {
          fieldId: "f1",
          previousValue: '["o1"]',
          newValue: '["o1","removed"]',
        }),
        multi,
      ).detail,
    ).toBe("Red -> Red, removed");
    expect(
      describeActivity(
        act("FIELD_UPDATED", {
          fieldId: "f1",
          previousValue: '["o1"]',
          newValue: "[]",
        }),
        multi,
      ).detail,
    ).toBe("Red -> none");
    expect(
      describeActivity(
        act("FIELD_UPDATED", {
          fieldId: "f1",
          newValue: '["o1"]',
        }),
        look,
      ).detail,
    ).toBe('none -> ["o1"]');
  });
  it("names status options from and to", () => {
    expect(
      describeActivity(
        act("STATUS_CHANGED", { previousValue: "status_todo", newValue: "status_done" }),
        look,
      ),
    ).toEqual({ headline: "changed status", detail: "To Do -> Done" });
  });

  it("says who was assigned and unassigned", () => {
    expect(
      describeActivity(act("ASSIGNED", { previousValue: "u1", newValue: "u2" }), look).headline,
    ).toBe("assigned Ben and unassigned Ana");
  });

  it("formats dates, sprints, blockers and custom fields", () => {
    expect(describeActivity(act("DUE_DATE_CHANGED", { newValue: "2026-11-05" }), look)).toEqual({
      headline: "changed the due date",
      detail: "none -> D(2026-11-05)",
    });
    expect(describeActivity(act("SPRINT_CHANGED", { newValue: "s1" }), look).detail).toBe(
      "backlog -> Sprint 5",
    );
    expect(describeActivity(act("BLOCKED_BY_ADDED", { newValue: "t9" }), look).headline).toBe(
      "marked it blocked by #9 Login",
    );
    expect(describeActivity(act("FIELD_UPDATED", { fieldId: "f1", newValue: "o1" }), look)).toEqual(
      { headline: "changed Colour", detail: "none -> Red" },
    );
  });

  it("lists tag names and degrades on unknown actions", () => {
    expect(
      describeActivity(act("TAGS_CHANGED", { newValue: '["bug"]', previousValue: '["ui"]' }), look)
        .headline,
    ).toBe("added tags bug and removed tags ui");
    expect(describeActivity(act("SOMETHING_NEW"), look).headline).toBe("updated the task");
  });
});
