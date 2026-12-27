import { expect, it } from "vitest";
import { projectsSection } from "@/features/projects/utils/projectsSection";

it.each([
  ["/projects", "", "project"],
  ["/projects/abc", "?view=board", "project"],
  ["/projects/abc/time", "", "project"],
  ["/projects/task/abc", "", "project"],
  ["/projects/portfolio", "", "portfolio"],
  ["/projects/time", "?day=2026-10-19", "time"],
  ["/projects/time", "?tab=approvals&period=2026-10-19", "approvals"],
  ["/projects/time/review/user", "?day=2026-10-19", "approvals"],
])("files %s%s under %s", (pathname, search, section) => {
  expect(projectsSection(pathname, search)).toBe(section);
});
