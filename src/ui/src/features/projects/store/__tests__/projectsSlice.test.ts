import { describe, expect, it } from "vitest";
import type { Project, Task } from "@/features/projects/types/project";
import {
  SYSTEM_FIELD_IDS,
  type FieldDefinition,
  type SelectOption,
} from "@/features/projects/types/fields";
import type { RootState } from "@/app/store";
import {
  applyLiveDescription,
  applyTaskTimeSpent,
  optimisticUpdateTask,
  projectsSlice,
  selectSubtaskProgress,
  selectTaskById,
  selectTasksComplete,
  selectTaskSet,
  taskPagesMerged,
  taskSetOpened,
  type ProjectsState,
} from "@/features/projects/store/projectsSlice";
import { makeTask as makeFixture } from "@/features/projects/utils/__tests__/taskFixtures";
import {
  deleteTask,
  deleteTasks,
  fetchProjects,
  fetchTask,
  reorderFieldsThunk,
  searchProjectTasks,
  updateTask,
} from "@/features/projects/store/projectsThunks";

const reducer = projectsSlice.reducer;

const STATUSES: SelectOption[] = [
  { id: "status_backlog", label: "Backlog", color: "", sortOrder: 0, semantic: "todo" },
  { id: "status_doing", label: "Doing", color: "", sortOrder: 1, semantic: "in_progress" },
  { id: "status_done", label: "QA", color: "", sortOrder: 2, semantic: "review" },
  { id: "status_shipped", label: "Shipped", color: "", sortOrder: 3, semantic: "completed" },
];

const makeTask = (id: string, overrides: Partial<Task> = {}): Task => ({
  ...makeFixture({ id, title: id, status: "status_backlog" }),
  ...overrides,
});

function stateWith(tasks: Task[]): ProjectsState {
  const initial = reducer(undefined, { type: "@@init" });
  const project = {
    id: "proj-1",
    fieldDefinitions: [
      {
        id: SYSTEM_FIELD_IDS.STATUS,
        projectId: "proj-1",
        name: "Status",
        type: "single_select",
        isRequired: true,
        isSystem: true,
        sortOrder: 0,
        config: { options: STATUSES },
        createdAt: "",
        updatedAt: "",
      },
    ],
  } as unknown as Project;
  return {
    ...initial,
    projects: { [project.id]: project },
    tasks: Object.fromEntries(tasks.map((task) => [task.id, task])),
  };
}

const held = (state: ProjectsState) => ({ projects: state }) as unknown as RootState;

describe("optimisticUpdateTask", () => {
  it("stamps completedAt on a move to a custom completed status", () => {
    const state = stateWith([makeTask("task")]);
    const next = reducer(state, optimisticUpdateTask({ id: "task", status: "status_shipped" }));
    expect(next.tasks.task.completedAt).not.toBeNull();
  });

  it("ignores a status whose id reads like done but whose semantic is review", () => {
    const state = stateWith([makeTask("task")]);
    const next = reducer(state, optimisticUpdateTask({ id: "task", status: "status_done" }));
    expect(next.tasks.task.completedAt).toBeNull();
  });

  it("clears completedAt on a move out of the completed status", () => {
    const state = stateWith([
      makeTask("task", { status: "status_shipped", completedAt: "2026-09-01T00:00:00Z" }),
    ]);
    const next = reducer(state, optimisticUpdateTask({ id: "task", status: "status_doing" }));
    expect(next.tasks.task.completedAt).toBeNull();
  });
});

describe("subtask counts", () => {
  const done = { status: "status_shipped", completedAt: "2026-09-01T00:00:00Z" };
  const counts = (state: ProjectsState, id: string) => selectSubtaskProgress(held(state)).get(id);

  it("follow a subtask that completes, moves to another parent and is deleted", () => {
    let state = stateWith([
      makeTask("parent"),
      makeTask("other"),
      makeTask("a", { parentId: "parent" }),
      makeTask("b", { parentId: "parent", ...done }),
    ]);
    expect(counts(state, "parent")).toEqual({ total: 2, completed: 1 });

    state = reducer(state, optimisticUpdateTask({ id: "a", status: "status_shipped" }));
    expect(counts(state, "parent")).toEqual({ total: 2, completed: 2 });

    state = reducer(state, optimisticUpdateTask({ id: "b", parentId: "other" }));
    expect(counts(state, "parent")).toEqual({ total: 1, completed: 1 });
    expect(counts(state, "other")).toEqual({ total: 1, completed: 1 });

    state = reducer(state, deleteTask.fulfilled(undefined, "req", "b"));
    state = reducer(state, deleteTasks.fulfilled(["a"], "req", ["a"]));
    expect(counts(state, "parent")).toBeUndefined();
    expect(Object.keys(state.tasks)).toEqual(["parent", "other"]);
  });
});

it("rolls back every field when a combined board update fails", () => {
  const task = makeTask("task", { assigneeIds: ["amy"], sortOrder: 1000 });
  const original = stateWith([task]);
  const request = { id: task.id, status: "status_shipped", sortOrder: 0, assigneeIds: ["zoe"] };
  let state = reducer(original, optimisticUpdateTask(request));
  state = reducer(state, updateTask.pending("request", request));
  expect(state.tasks.task).toMatchObject(request);
  state = reducer(state, updateTask.rejected(null, "request", request, "Task is blocked"));
  expect(state.tasks).toEqual(original.tasks);
  expect(state.editedTasks).toEqual({});
});

describe("tasks arriving around the project list", () => {
  const project = { id: "proj-1" } as Project;
  const listed = (projects: Project[]) =>
    fetchProjects.fulfilled(projects, "list-request", undefined);
  const opened = taskSetOpened({ projectId: "proj-1", stored: null });
  const arrive = (tasks: Task[]) =>
    taskPagesMerged({
      projectId: "proj-1",
      requestId: "page",
      tasks,
      removedTaskIds: [],
      cursor: "c1",
      complete: true,
    });

  it("keeps tasks that land before the list, and after it once it names the project", () => {
    let state = reducer(reducer(undefined, opened), arrive([makeTask("a"), makeTask("b")]));
    expect(Object.keys(state.tasks)).toEqual(["a", "b"]);

    state = reducer(state, listed([project]));
    expect(Object.keys(state.tasks)).toEqual(["a", "b"]);
    expect(selectTasksComplete("proj-1")(held(state))).toBe(true);
  });

  it("forgets the tasks and the sync position when the list leaves the project out", () => {
    let state = reducer(reducer(undefined, opened), arrive([makeTask("a")]));
    state = reducer(state, listed([]));
    expect(state.tasks).toEqual({});
    expect(selectTaskSet("proj-1")(held(state))).toBeUndefined();
  });

  it("drops a late page of a project the list no longer has", () => {
    let state = reducer(reducer(undefined, opened), listed([]));
    state = reducer(state, arrive([makeTask("a")]));
    expect(state.tasks).toEqual({});
    expect(state.taskSets).toEqual({});
  });

  it("drops late picker matches of a project the list no longer has", () => {
    const arg = { projectId: "proj-1", query: "a" };
    const state = reducer(
      reducer(undefined, listed([])),
      searchProjectTasks.fulfilled([makeTask("a")], "search", arg),
    );
    expect(state.tasks).toEqual({});
  });

  it("keeps picker matches that land before the list", () => {
    const arg = { projectId: "proj-1", query: "a" };
    const state = reducer(undefined, searchProjectTasks.fulfilled([makeTask("a")], "search", arg));
    expect(Object.keys(state.tasks)).toEqual(["a"]);
  });

  it("treats a project id that names an object member like any other", () => {
    const empty = reducer(undefined, { type: "init" });
    expect(selectTaskSet("constructor")(held(empty))).toBeUndefined();
    const state = reducer(empty, taskSetOpened({ projectId: "__proto__", stored: null }));
    expect(Object.keys(state.taskSets)).toHaveLength(1);
    expect(selectTaskSet("__proto__")(held(state))?.complete).toBe(false);
  });

  it.each(["__proto__", "constructor"])("finds no task behind the URL id %s", (id) => {
    const empty = stateWith([]);
    expect(selectTaskById(id)(held(empty))).toBeUndefined();
    const after = [
      optimisticUpdateTask({ id, title: "x" }),
      applyLiveDescription({ id, description: "x" }),
      applyTaskTimeSpent({ id, timeSpentMinutes: 5 }),
    ].reduce(reducer, empty);
    expect(after).toEqual(empty);
    expect({}).not.toHaveProperty("timeSpentMinutes");
    expect(Object).not.toHaveProperty("timeSpentMinutes");
  });
});

describe("live descriptions", () => {
  it("keeps the live text when a later server row still carries the old one", () => {
    const task = makeTask("t1", { description: "old" });
    const live = reducer(stateWith([task]), applyLiveDescription({ id: "t1", description: "new" }));
    expect(live.tasks.t1.description).toBe("new");

    const request = { id: "t1", status: "status_doing" };
    const settled = reducer(
      live,
      updateTask.fulfilled({ task: { ...task, status: "status_doing" } }, "req", request),
    );
    expect(settled.tasks.t1).toMatchObject({ status: "status_doing", description: "new" });
  });

  it("accepts the server description when the request asked to change it", () => {
    const task = makeTask("t1", { description: "old" });
    const live = reducer(stateWith([task]), applyLiveDescription({ id: "t1", description: "new" }));
    const request = { id: "t1", description: "typed" };
    const settled = reducer(
      live,
      updateTask.fulfilled({ task: { ...task, description: "typed" } }, "req", request),
    );
    expect(settled.tasks.t1.description).toBe("typed");
    expect(settled.liveDescriptionIds).toEqual({});
  });

  it("does not roll the live text back when an unrelated update fails", () => {
    const task = makeTask("t1", { description: "old" });
    const live = reducer(stateWith([task]), applyLiveDescription({ id: "t1", description: "new" }));
    const request = { id: "t1", status: "status_doing" };
    const rejected = reducer(live, updateTask.rejected(null, "req", request, "blocked"));
    expect(rejected.tasks.t1.description).toBe("new");
  });

  it("accepts a later peer description from the project sync", () => {
    const task = makeTask("t1", { description: "old" });
    const live = reducer(stateWith([task]), applyLiveDescription({ id: "t1", description: "new" }));
    const synced = [
      taskSetOpened({ projectId: "proj-1", stored: null }),
      taskPagesMerged({
        projectId: "proj-1",
        requestId: "page",
        tasks: [{ ...task, description: "rendered" }],
        removedTaskIds: [],
        cursor: "c1",
        complete: true,
      }),
    ].reduce(reducer, live);
    expect(synced.tasks.t1.description).toBe("rendered");
    expect(synced.liveDescriptionIds).toEqual({});
  });

  it("keeps the live text under an edit that is refused later", () => {
    const task = makeTask("t1", { description: "old" });
    const request = { id: "t1", title: "Renamed" };
    let state = reducer(stateWith([task]), optimisticUpdateTask(request));
    state = reducer(state, updateTask.pending("req", request));
    state = reducer(state, applyLiveDescription({ id: "t1", description: "new" }));
    state = reducer(state, updateTask.rejected(null, "req", request, "blocked"));
    expect(state.tasks.t1).toMatchObject({ title: "t1", description: "new" });
  });
});

it("updates a collapsed task description after a content-change refetch", () => {
  const initial = stateWith([makeTask("t1", { description: "before" })]);
  const next = reducer(
    initial,
    fetchTask.fulfilled(makeTask("t1", { description: "peer edit" }), "request", "t1"),
  );
  expect(next.tasks.t1.description).toBe("peer edit");
});

describe("reorderFieldsThunk", () => {
  const field = (id: string, sortOrder: number, isSystem: boolean): FieldDefinition => ({
    id,
    projectId: "proj-1",
    name: id,
    type: "text",
    isRequired: false,
    isSystem,
    sortOrder,
    config: {},
    createdAt: "",
    updatedAt: "",
  });

  function fieldState(): ProjectsState {
    const state = stateWith([]);
    const project = {
      ...state.projects["proj-1"],
      fieldDefinitions: [
        field("title", 0, true),
        field("status", 1, true),
        field("a", 0, false),
        field("b", 1, false),
        field("c", 2, false),
      ],
    };
    return { ...state, projects: { "proj-1": project } };
  }

  const ids = (state: ProjectsState) =>
    state.projects["proj-1"].fieldDefinitions.map((definition) => definition.id);

  it("shows the new order before the server answers and keeps system fields in front", () => {
    const state = reducer(
      fieldState(),
      reorderFieldsThunk.pending("r1", { projectId: "proj-1", fieldIds: ["c", "a", "b"] }),
    );

    expect(ids(state)).toEqual(["title", "status", "c", "a", "b"]);
  });

  it("takes over the list the server returns", () => {
    const state = reducer(
      fieldState(),
      reorderFieldsThunk.fulfilled([field("title", 0, true), field("b", 0, false)], "r1", {
        projectId: "proj-1",
        fieldIds: ["b"],
      }),
    );

    expect(ids(state)).toEqual(["title", "b"]);
  });
});
