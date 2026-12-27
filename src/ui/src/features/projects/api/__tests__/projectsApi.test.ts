import { create } from "@bufbuild/protobuf";
import { expect, it, vi } from "vitest";
import { ProjectSchema } from "@uniffy/proto/projects/v1/projects_pb";
import { projectsApi } from "@/features/projects/api/projectsApi";

const fixture = vi.hoisted(() => ({ listProjects: vi.fn() }));
vi.mock("@/config/api", () => ({ unaryTransport: {}, transport: {} }));
vi.mock("@connectrpc/connect", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@connectrpc/connect")>()),
  createClient: () => fixture,
}));

it("lists the projects past the first page, each one once", async () => {
  const page = (...ids: string[]) => ids.map((id) => create(ProjectSchema, { id }));
  fixture.listProjects.mockImplementation(({ pagination }) =>
    Promise.resolve({
      projects: pagination.page === 1 ? page("a", "b") : page("b", "c"),
      pagination: { totalPages: 2 },
    }),
  );
  const { projects } = await projectsApi.listProjects("org");
  expect(projects.map((project) => project.id)).toEqual(["a", "b", "c"]);
  expect(fixture.listProjects).toHaveBeenCalledTimes(2);
});
