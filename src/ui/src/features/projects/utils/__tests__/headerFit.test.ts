import { expect, it } from "vitest";
import { headerFit } from "@/features/projects/utils/headerFit";

const content = {
  projectName: "Mobile App 3.0",
  viewNames: ["Table", "Board", "Roadmap", "Backlog", "Graph", "Resources"],
  activeViewName: "Board",
  isDirty: false,
  touch: false,
};

it("sheds words as the bar narrows, then moves the tools to a second row", () => {
  const at = (barWidth: number) => headerFit({ ...content, barWidth });
  expect(at(1900)).toMatchObject({ stacked: false, viewNames: "all", roomy: true });
  expect(at(1165)).toMatchObject({ stacked: false, viewNames: "active", toolNames: true });
  expect(at(1080)).toMatchObject({ stacked: false, toolNames: false, searchField: true });
  expect(at(960)).toMatchObject({ sprint: true, searchField: false });
  expect(at(820)).toMatchObject({ stacked: false, sprint: false });
  expect(at(560)).toMatchObject({ stacked: true, viewNames: "active" });
  expect(at(360)).toMatchObject({ stacked: true, viewNames: "none" });
});

it("gives way sooner to a long name, more views or an unsaved draft", () => {
  const bar = { ...content, barWidth: 1165 };
  expect(headerFit(bar).toolNames).toBe(true);
  expect(headerFit({ ...bar, projectName: "Platform Reliability Program" }).toolNames).toBe(false);
  expect(headerFit({ ...bar, isDirty: true }).toolNames).toBe(false);
  expect(headerFit({ ...bar, viewNames: [...bar.viewNames, "Mine", "Late"] }).toolNames).toBe(
    false,
  );
});
