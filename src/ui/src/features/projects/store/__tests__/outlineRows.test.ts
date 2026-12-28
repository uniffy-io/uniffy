import { describe, expect, it } from "vitest";
import { projectsUiReducer, toggleOutlineRow } from "@/features/projects/store/projectsUiSlice";
import { createTask } from "@/features/projects/store/projectsThunks";
import { initialProjectsUiState } from "@/features/projects/types/ui";
import { makeTask } from "@/features/projects/utils/__tests__/taskFixtures";

const created = (parentId: string | null) =>
  createTask.fulfilled(
    { task: makeTask({ id: "child", projectId: "proj-1", parentId }) },
    "request",
    { projectId: "proj-1", title: "Child" },
  );

describe("outline rows", () => {
  it("opens the parent of a subtask the person creates", () => {
    const state = projectsUiReducer(initialProjectsUiState, created("parent"));
    expect(state.outlineExpanded).toEqual({ "proj-1": ["parent"] });
  });

  it("keeps an open parent open when it gets another subtask", () => {
    const open = projectsUiReducer(
      initialProjectsUiState,
      toggleOutlineRow({ projectId: "proj-1", taskId: "parent" }),
    );
    expect(projectsUiReducer(open, created("parent"))).toBe(open);
  });

  it("opens nothing for a task without a parent", () => {
    expect(projectsUiReducer(initialProjectsUiState, created(null))).toBe(initialProjectsUiState);
  });
});
