import { expect, it } from "vitest";
import { BRAND_AXIS_END, BRAND_AXIS_START, brandAxisColor } from "@/config/theme/brandGradients";
import type { Project } from "@/features/projects/types";
import type { ProjectGroup } from "@/features/projects/utils/projectGroups";
import { projectShades } from "@/features/projects/utils/projectShades";

const group = (id: ProjectGroup["id"], ...projectIds: string[]): ProjectGroup => ({
  id,
  label: id,
  projects: projectIds.map((projectId) => ({ id: projectId, color: "#f97316" }) as Project),
});

it("sweeps the brand axis across groups and ignores the stored colour", () => {
  expect(projectShades([group("personal", "a"), group("organization", "b", "c")])).toEqual({
    a: BRAND_AXIS_START,
    b: brandAxisColor(0.5),
    c: BRAND_AXIS_END,
  });
});

it("shades a lone project and an empty list", () => {
  expect(projectShades([group("personal", "a")])).toEqual({ a: BRAND_AXIS_START });
  expect(projectShades([])).toEqual({});
});
