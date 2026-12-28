import { describe, expect, it, vi } from "vitest";
import { create } from "@bufbuild/protobuf";
import { FieldType, SortDirection, TaskSortSchema } from "@uniffy/proto/projects/v1/projects_pb";
import type { SerializedTask } from "@features/projects/projectsSerializer";
import { buildTaskRelations } from "@features/projects/taskRelations";
import { fieldRef } from "@features/projects/viewDefinition";
import { sortTasks, type SortContext } from "@features/projects/viewSort";

vi.mock("@core/datetimePrefs", () => ({ getEffectiveTimeZone: () => "UTC" }));

// The order of every kind of value is pinned by viewConformance.test.ts, shared with the server.

const task = (id: string, sortOrder: number, points: number) =>
  ({
    id,
    sortOrder,
    number: 1,
    fieldValues: { points: JSON.stringify(points) },
  }) as unknown as SerializedTask;

const TASKS = [task("a", 3, 1), task("b", 2, 1), task("c", 1, 2)];

const context: SortContext = {
  relations: buildTaskRelations(TASKS),
  fieldsById: new Map([["points", { id: "points", type: FieldType.NUMBER, options: [] }]]),
  sprints: [],
  taskTypes: [],
  nameOf: () => undefined,
  timeZone: "UTC",
};

const by = (fieldId: string, direction = SortDirection.ASC) =>
  create(TaskSortSchema, { field: fieldRef(fieldId), direction });

const order = (...keys: ReturnType<typeof by>[]) =>
  sortTasks(TASKS, keys, context).map(({ id }) => id);

describe("sorting a view", () => {
  it("skips a deleted field and goes on with the next key, ties in manual order", () => {
    expect(order(by("removed"), by("points"))).toEqual(["b", "a", "c"]);
  });

  it("falls back to manual order when every sorted field was deleted", () => {
    expect(order(by("removed", SortDirection.DESC))).toEqual(["c", "b", "a"]);
  });

  it("leaves the list it was given alone", () => {
    const given = Object.freeze([...TASKS]) as SerializedTask[];
    sortTasks(given, [by("points")], context);
    sortTasks(given, [], context);
    expect(given).toEqual(TASKS);
  });
});
