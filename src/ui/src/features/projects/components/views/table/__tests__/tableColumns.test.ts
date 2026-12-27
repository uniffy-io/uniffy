import { expect, it } from "vitest";
import {
  ID_COLUMN_KEY,
  VIRTUAL_FIELDS,
  columnStyle,
  columnWidthProperty,
  tableWidthStyle,
} from "@/features/projects/components/views/table/tableColumns";
import type { FieldDefinition } from "@/features/projects/types";

const status = { id: "field_status", type: "single_select" } as FieldDefinition;

it("sizes each column from the stored width, else its default", () => {
  const style = tableWidthStyle([status], { [ID_COLUMN_KEY]: 90 }) as Record<string, string>;
  expect(style[columnWidthProperty(ID_COLUMN_KEY)]).toBe("90px");
  expect(style[columnWidthProperty("field_title")]).toBe("300px");
  expect(style[columnWidthProperty("field_status")]).toBe("120px");
});

it("keeps the table as wide as its columns through the same properties", () => {
  const fields = [status, ...VIRTUAL_FIELDS];
  const { minWidth } = tableWidthStyle(fields, {});
  for (const key of [ID_COLUMN_KEY, "field_title", ...fields.map((field) => field.id)]) {
    expect(minWidth).toContain(columnStyle(key).width);
  }
});

it("makes a valid property of any field id", () => {
  expect(columnWidthProperty("custom field:1.2")).toBe("--column-custom_field_1_2");
});
