import { expect, it } from "vitest";
import { AccessMode } from "@uniffy/proto/common/v1/common_pb";
import { projectShades } from "@features/projects/projectShades";
import { brandAxisColor } from "@theme/brandRamp";

const project = (id: string, ownerId: string, accessMode: AccessMode) => ({
  id,
  ownerId,
  accessMode,
});

it("sweeps the brand axis in the web sidebar's order", () => {
  const projects = [
    project("org-b", "me", AccessMode.OPEN_TO_ORG),
    project("mine", "me", AccessMode.OWNER_ONLY),
    project("org-a", "other", AccessMode.OPEN_TO_ORG),
    project("theirs", "other", AccessMode.EXPLICIT_MEMBERS),
  ];
  expect(projectShades(projects, "me")).toEqual({
    mine: brandAxisColor(0),
    theirs: brandAxisColor(1 / 3),
    "org-b": brandAxisColor(2 / 3),
    "org-a": brandAxisColor(1),
  });
});

it("starts a lone project at violet", () => {
  expect(projectShades([project("mine", "me", AccessMode.OWNER_ONLY)], "me")).toEqual({
    mine: "#694aff",
  });
});
