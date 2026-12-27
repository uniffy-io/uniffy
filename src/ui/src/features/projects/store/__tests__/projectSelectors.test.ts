import { describe, expect, it } from "vitest";
import type { RootState } from "@/app/store";
import {
  selectSprintsForProject,
  setSprintsError,
  setSprintsForProject,
  sprintsReducer,
} from "@/features/projects/store/sprintsSlice";
import {
  projectsReducer,
  selectAllTasks,
  selectSubtasksByParent,
  selectTasksForProject,
} from "@/features/projects/store/projectsSlice";
import { fetchActivities } from "@/features/projects/store/projectsThunks";
import type { Sprint, Task } from "@/features/projects/types/project";
import { makeTask } from "@/features/projects/utils/__tests__/taskFixtures";

function sprint(id: string, sortOrder: number): Sprint {
  return {
    id,
    projectId: "project-1",
    organizationId: "org-1",
    name: id,
    goal: "",
    status: "planned",
    startDate: null,
    endDate: null,
    sortOrder,
    taskCount: 0,
    completedTaskCount: 0,
    createdAt: "2026-09-01T00:00:00Z",
    updatedAt: "2026-09-01T00:00:00Z",
  };
}

const withSprints = (sprints: ReturnType<typeof sprintsReducer>) =>
  ({ sprints }) as unknown as RootState;

describe("selectSprintsForProject", () => {
  const loaded = sprintsReducer(
    undefined,
    setSprintsForProject({ projectId: "project-1", sprints: [sprint("b", 2), sprint("a", 1)] }),
  );

  it("sorts by sort order", () => {
    const result = selectSprintsForProject("project-1")(withSprints(loaded));
    expect(result.map((s) => s.id)).toEqual(["a", "b"]);
  });

  it("returns the same array until the sprints change", () => {
    const state = withSprints(loaded);
    const first = selectSprintsForProject("project-1")(state);
    expect(selectSprintsForProject("project-1")(state)).toBe(first);

    const unrelated = withSprints(sprintsReducer(loaded, setSprintsError("offline")));
    expect(selectSprintsForProject("project-1")(unrelated)).toBe(first);

    const changed = withSprints(
      sprintsReducer(loaded, setSprintsForProject({ projectId: "project-1", sprints: [] })),
    );
    expect(selectSprintsForProject("project-1")(changed)).toEqual([]);
  });

  it("keeps a separate result per project", () => {
    const state = withSprints(loaded);
    const empty = selectSprintsForProject("project-2")(state);
    expect(empty).toEqual([]);
    expect(selectSprintsForProject("project-1")(state)).toHaveLength(2);
    expect(selectSprintsForProject("project-2")(state)).toBe(empty);
  });
});

describe("task list selectors", () => {
  const initial = projectsReducer(undefined, { type: "@@init" });
  const withTasks = (tasks: Task[]) => ({
    ...initial,
    tasks: Object.fromEntries(tasks.map((task) => [task.id, task])),
  });
  const root = (projects: ReturnType<typeof projectsReducer>) =>
    ({ projects }) as unknown as RootState;

  it("keep their arrays when the slice changes but no task does", () => {
    const loaded = withTasks([makeTask({ id: "a", projectId: "p" })]);
    const selectProject = selectTasksForProject("p");
    const all = selectAllTasks(root(loaded));
    const own = selectProject(root(loaded));

    const unrelated = projectsReducer(
      loaded,
      fetchActivities.fulfilled({ taskId: "a", activities: [] }, "request", "a"),
    );
    expect(unrelated).not.toBe(loaded);
    expect(selectAllTasks(root(unrelated))).toBe(all);
    expect(selectProject(root(unrelated))).toBe(own);
  });

  it("index live subtasks by parent in number order", () => {
    const byParent = selectSubtasksByParent(
      root(
        withTasks([
          makeTask({ id: "late", parentId: "epic", number: 9 }),
          makeTask({ id: "gone", parentId: "epic", number: 3, deletedAt: "2026-12-01T00:00:00Z" }),
          makeTask({ id: "early", parentId: "epic", number: 2 }),
          makeTask({ id: "epic", number: 1 }),
        ]),
      ),
    );
    expect(byParent.get("epic")?.map((task) => task.id)).toEqual(["early", "late"]);
    expect(byParent.has("early")).toBe(false);
  });
});
