import { readFileSync } from "node:fs";
import { fromJson, type JsonValue } from "@bufbuild/protobuf";
import { describe, expect, it, vi } from "vitest";
import { FieldType, ViewDefinitionSchema } from "@uniffy/proto/projects/v1/projects_pb";
import type {
  SerializedFieldDefinition,
  SerializedTask,
} from "@features/projects/projectsSerializer";
import { buildTaskRelations } from "@features/projects/taskRelations";
import { filterTasks, type FilterContext } from "@features/projects/viewFilter";
import { sortTasks } from "@features/projects/viewSort";

vi.mock("@core/datetimePrefs", () => ({ getEffectiveTimeZone: () => "UTC" }));

/** The case file the web evaluator and the server's SQL are held to as well. */
interface CaseFile {
  context: { today: string; time_zone: string; current_user: string; active_sprint: string };
  users: { id: string; name: string }[];
  sprints: { id: string }[];
  fields: { id: string; type: string; options?: string[] }[];
  tasks: {
    id: string;
    title: string;
    task_type?: string;
    status?: string;
    priority?: string;
    parent?: string;
    assignees?: string[];
    tags?: string[];
    sprint?: string;
    due_date?: string;
    completed_at?: string;
    blocked_by?: string[];
    is_milestone?: boolean;
    number: number;
    sort_order: number;
    created_at: string;
    updated_at: string;
    creator: string;
    field_values: Record<string, unknown>;
  }[];
  filters: { name: string; time_zone?: string; filter: JsonValue; expected: string[] }[];
  rejected_filters: { name: string; filter: JsonValue }[];
  sorts: { name: string; sort: JsonValue[]; expected: string[] }[];
}

const CASES: CaseFile = JSON.parse(
  readFileSync(
    new URL("../../../../../proto/tests/fixtures/view_filter_cases.json", import.meta.url),
    "utf8",
  ),
);

const MONDAY = 1;

const TASKS = CASES.tasks.map(
  (task) =>
    ({
      id: task.id,
      title: task.title,
      taskType: task.task_type ?? "task",
      status: task.status ?? "status_todo",
      priority: task.priority ?? "priority_medium",
      parentId: task.parent,
      assigneeIds: task.assignees ?? [],
      tags: (task.tags ?? []).map((id) => ({ id, name: id, color: "" })),
      sprintId: task.sprint,
      startDate: null,
      dueDate: task.due_date ?? null,
      completedAt: task.completed_at,
      blockedByTaskIds: task.blocked_by ?? [],
      isMilestone: task.is_milestone ?? false,
      number: task.number,
      sortOrder: task.sort_order,
      createdAt: task.created_at,
      updatedAt: task.updated_at,
      ownerId: task.creator,
      fieldValues: Object.fromEntries(
        Object.entries(task.field_values).map(([id, value]) => [id, JSON.stringify(value)]),
      ),
    }) as unknown as SerializedTask,
);

const FIELDS = new Map(
  CASES.fields.map(({ id, type, options = [] }) => [
    id,
    {
      id,
      type: FieldType[type.toUpperCase() as keyof typeof FieldType],
      options: options.map((option, sortOrder) => ({
        id: option,
        label: option,
        color: "",
        sortOrder,
      })),
    } as SerializedFieldDefinition,
  ]),
);

const RELATIONS = buildTaskRelations(TASKS);

const context = (timeZone = CASES.context.time_zone): FilterContext => ({
  relations: RELATIONS,
  fieldsById: FIELDS,
  currentUserId: CASES.context.current_user,
  activeSprintId: CASES.context.active_sprint,
  today: CASES.context.today,
  timeZone,
  weekStartsOn: MONDAY,
});

const definition = (parts: { filter?: JsonValue; sort?: JsonValue[] }) =>
  fromJson(ViewDefinitionSchema, { table: {}, ...parts });

describe("view filter conformance", () => {
  it.each(CASES.filters)("$name", ({ filter, expected, time_zone }) => {
    const kept = filterTasks(TASKS, definition({ filter }).filter, context(time_zone));
    expect(kept.map((task) => task.id).sort()).toEqual(expected);
  });

  // The server refuses these; a view saved before its field was deleted shows nothing here.
  it.each(CASES.rejected_filters)("$name keeps nothing", ({ filter }) => {
    expect(filterTasks(TASKS, definition({ filter }).filter, context())).toEqual([]);
  });
});

describe("view sort conformance", () => {
  it.each(CASES.sorts)("$name", ({ sort, expected }) => {
    const names = new Map(CASES.users.map((user) => [user.id, user.name]));
    const sorted = sortTasks(TASKS, definition({ sort }).sort, {
      relations: RELATIONS,
      fieldsById: FIELDS,
      sprints: CASES.sprints,
      taskTypes: ["task", "bug", "feature", "story", "epic"],
      nameOf: (id) => names.get(id),
      timeZone: CASES.context.time_zone,
    });
    expect(sorted.map((task) => task.id)).toEqual(expected);
  });
});
