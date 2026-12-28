import { configureStore } from "@reduxjs/toolkit";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AppDispatch } from "@/app/store";
import { projectsApi } from "@/features/projects/api/projectsApi";
import { projectsSlice } from "@/features/projects/store/projectsSlice";
import { deleteStatusThunk } from "@/features/projects/store/projectsThunks";
import { registerOpenProject } from "@/features/projects/sync/openProjects";
import { SYSTEM_FIELD_IDS, type FieldDefinition } from "@/features/projects/types/fields";
import type { Project } from "@/features/projects/types/project";

vi.mock("@/features/projects/api/projectsApi", () => ({ projectsApi: { deleteStatus: vi.fn() } }));

const statusField = (...ids: string[]) =>
  ({
    id: SYSTEM_FIELD_IDS.STATUS,
    projectId: "project",
    config: { options: ids.map((id, sortOrder) => ({ id, label: id, color: "", sortOrder })) },
  }) as FieldDefinition;

function fixture() {
  const initial = projectsSlice.reducer(undefined, { type: "init" });
  const project = { id: "project", fieldDefinitions: [statusField("todo", "review", "done")] };
  const store = configureStore({
    reducer: {
      projects: projectsSlice.reducer,
      auth: () => ({ currentOrganizationId: "org" }),
    },
    preloadedState: {
      projects: { ...initial, projects: { project: project as Project } },
    },
  });
  const statuses = () =>
    store
      .getState()
      .projects.projects.project.fieldDefinitions[0].config.options?.map((option) => option.id);
  return { dispatch: store.dispatch as AppDispatch, statuses };
}

const request = { projectId: "project", statusId: "review", moveToStatusId: "todo" };

describe("deleteStatusThunk", () => {
  const sync = vi.fn();
  let close: () => void;

  beforeEach(() => {
    vi.resetAllMocks();
    close = registerOpenProject("project", sync);
  });
  afterEach(() => close());

  it("takes over the field the server returns and reads the tasks it moved", async () => {
    const { dispatch, statuses } = fixture();
    vi.mocked(projectsApi.deleteStatus).mockResolvedValue({
      field: statusField("todo", "done"),
      movedTaskCount: 3,
    });
    await dispatch(deleteStatusThunk(request));
    expect(projectsApi.deleteStatus).toHaveBeenCalledWith("project", "review", "todo", "org");
    expect(statuses()).toEqual(["todo", "done"]);
    expect(sync).toHaveBeenCalledOnce();
  });

  it("keeps the status when the server refuses", async () => {
    const { dispatch, statuses } = fixture();
    vi.mocked(projectsApi.deleteStatus).mockRejectedValue(new Error("Tasks use this status"));
    const result = await dispatch(deleteStatusThunk(request));
    expect(result.payload).toBe("Tasks use this status");
    expect(statuses()).toEqual(["todo", "review", "done"]);
    expect(sync).not.toHaveBeenCalled();
  });
});
