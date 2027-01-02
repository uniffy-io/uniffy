import { create } from "@bufbuild/protobuf";
import { ListTasksResponseSchema } from "@uniffy/proto/projects/v1/projects_pb";
import { describe, expect, it, vi } from "vitest";
import { findTaskByKey, parseTaskKey, startsTaskKey } from "@features/projects/taskKey";

vi.mock("@features/projects/projectsApi", () => ({ projectsApi: {} }));

describe("parseTaskKey", () => {
  it("reads a whole key in any case", () => {
    expect(parseTaskKey("MOB-26")).toEqual({ slug: "MOB", number: 26 });
    expect(parseTaskKey(" mob-26 ")).toEqual({ slug: "MOB", number: 26 });
    expect(parseTaskKey("Q4X-7")).toEqual({ slug: "Q4X", number: 7 });
  });

  it.each(["MOB", "MOB-", "26", "MOB 26", "MOB-26 login", "re-2fa", "4G-1", "T-1"])(
    "takes %s for a word",
    (text) => expect(parseTaskKey(text)).toBeNull(),
  );
});

describe("startsTaskKey", () => {
  it("narrows from the project part to the whole key", () => {
    for (const text of ["mob", "MOB-", "MOB-2", "mob-26 "]) {
      expect(startsTaskKey(text, "MOB-26")).toBe(true);
    }
  });

  it("leaves words and other keys alone", () => {
    for (const text of ["mo", "", "mobile", "MOB-7", "26"]) {
      expect(startsTaskKey(text, "MOB-26")).toBe(false);
    }
  });
});

describe("findTaskByKey", () => {
  const projects = [
    { id: "web", slug: "WEB" },
    { id: "mobile", slug: "MOB" },
  ];

  it("asks the project of the key for one task by its number", async () => {
    const listTasks = vi.fn(async (_request: unknown) =>
      create(ListTasksResponseSchema, { tasks: [{ id: "task", number: 26, title: "Push" }] }),
    );
    const task = await findTaskByKey("org", { slug: "MOB", number: 26 }, projects, listTasks);
    expect(task?.id).toBe("task");
    expect(listTasks.mock.calls[0][0]).toMatchObject({ projectId: "mobile", limit: 1 });
  });

  it("asks nothing for a project the person does not see", async () => {
    const listTasks = vi.fn();
    expect(await findTaskByKey("org", { slug: "HR", number: 1 }, projects, listTasks)).toBeNull();
    expect(listTasks).not.toHaveBeenCalled();
  });
});
