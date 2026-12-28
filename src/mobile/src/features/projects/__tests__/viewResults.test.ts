import { create } from "@bufbuild/protobuf";
import { describe, expect, it, vi } from "vitest";
import { ViewDefinitionSchema } from "@uniffy/proto/projects/v1/projects_pb";
import { usesTaskOutline } from "@features/projects/viewResults";

vi.mock("@core/datetimePrefs", () => ({ getEffectiveTimeZone: () => "UTC" }));

describe("view task rows", () => {
  it("shows children once as flat rows without expanding them under parents", () => {
    const definition = create(ViewDefinitionSchema, {
      layout: { case: "table", value: { flat: true } },
    });
    expect(usesTaskOutline(definition, false)).toBe(false);
    expect(usesTaskOutline(definition, true)).toBe(false);
  });

  it("uses outlines only for unfiltered nested tables", () => {
    const definition = create(ViewDefinitionSchema, { layout: { case: "table", value: {} } });
    expect(usesTaskOutline(definition, false)).toBe(true);
    expect(usesTaskOutline(definition, true)).toBe(false);
  });
});
