import { expect, it } from "vitest";
import { AccessMode } from "@uniffy/proto/common/v1/common_pb";
import type { Project } from "@/features/projects/types";
import { groupProjects } from "@/features/projects/utils/projectGroups";

const project = (id: string, ownerId: string, accessMode: AccessMode) =>
  ({ id, ownerId, accessMode }) as Project;

it("splits projects by who sees them, keeps their order and drops empty groups", () => {
  const groups = groupProjects(
    [
      project("org-b", "me", AccessMode.OPEN_TO_ORG),
      project("mine", "me", AccessMode.OWNER_ONLY),
      project("org-a", "other", AccessMode.OPEN_TO_ORG),
    ],
    "me",
  );
  expect(groups.map(({ id, projects }) => [id, projects.map((p) => p.id)])).toEqual([
    ["personal", ["mine"]],
    ["organization", ["org-b", "org-a"]],
  ]);
});

it("lists a project someone else shared", () => {
  const [group] = groupProjects([project("theirs", "other", AccessMode.EXPLICIT_MEMBERS)], "me");
  expect(group.id).toBe("shared");
});
