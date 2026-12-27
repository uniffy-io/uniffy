import type { CSSProperties } from "react";
import { TaskPseudoField } from "@uniffy/proto/projects/v1/projects_pb";
import { TABLE_COLUMNS } from "@/features/projects/constants";
import { SYSTEM_FIELD_IDS } from "@/features/projects/types";
import type { FieldDefinition } from "@/features/projects/types";
import type { ColumnWidths } from "@/features/projects/types/ui";
import type { ViewFieldRef } from "@/features/projects/types/views";
import { fieldRef, pseudoRef } from "@/features/projects/utils/viewFields";

// Column keys of the table chrome; everything else is keyed by its field id.
export const ID_COLUMN_KEY = "__id__";
export const TITLE_COLUMN_KEY = SYSTEM_FIELD_IDS.TITLE;
export const TAGS_COLUMN_KEY = "__tags__";
export const ESTIMATE_COLUMN_KEY = "__estimate__";
export const SPENT_COLUMN_KEY = "__spent__";

const TAGS_VIRTUAL_FIELD: FieldDefinition = {
  id: TAGS_COLUMN_KEY,
  projectId: "",
  name: "Tags",
  type: "text",
  isRequired: false,
  isSystem: true,
  sortOrder: 1000,
  config: {},
  createdAt: "",
  updatedAt: "",
};

/** Task attributes the column menu and the row renderer treat like any other field. */
export const VIRTUAL_FIELDS: readonly FieldDefinition[] = [
  TAGS_VIRTUAL_FIELD,
  {
    ...TAGS_VIRTUAL_FIELD,
    id: ESTIMATE_COLUMN_KEY,
    name: "Estimate",
    type: "number",
    sortOrder: 1001,
  },
  {
    ...TAGS_VIRTUAL_FIELD,
    id: SPENT_COLUMN_KEY,
    name: "Time spent",
    type: "number",
    sortOrder: 1002,
  },
];

/** The saved-view field a table column stands for: the ID column is the task number. */
export function columnRef(columnKey: string): ViewFieldRef {
  if (columnKey === ID_COLUMN_KEY) return pseudoRef(TaskPseudoField.NUMBER);
  if (columnKey === TAGS_COLUMN_KEY) return pseudoRef(TaskPseudoField.TAGS);
  if (columnKey === ESTIMATE_COLUMN_KEY) return pseudoRef(TaskPseudoField.ESTIMATED_MINUTES);
  if (columnKey === SPENT_COLUMN_KEY) return pseudoRef(TaskPseudoField.TIME_SPENT_MINUTES);
  return fieldRef(columnKey);
}

const CHROME_WIDTH =
  TABLE_COLUMNS.DRAG_WIDTH + TABLE_COLUMNS.CHECKBOX_WIDTH + TABLE_COLUMNS.MENU_WIDTH;

function defaultWidth(field: FieldDefinition): number {
  return TABLE_COLUMNS.DEFAULT_WIDTHS[field.type] || TABLE_COLUMNS.FALLBACK_WIDTH;
}

/** Widths live in custom properties, so dragging a column edge restyles the table without a render. */
export function columnWidthProperty(columnKey: string): string {
  return `--column-${columnKey.replace(/[^\w-]/g, "_")}`;
}

const COLUMN_STYLES = new Map<string, CSSProperties>();

export function columnStyle(columnKey: string): CSSProperties {
  let style = COLUMN_STYLES.get(columnKey);
  if (!style) {
    style = { width: `var(${columnWidthProperty(columnKey)})` };
    COLUMN_STYLES.set(columnKey, style);
  }
  return style;
}

/** The element style that sizes every column below it and keeps the table wide enough for them. */
export function tableWidthStyle(
  fields: readonly FieldDefinition[],
  widths: ColumnWidths,
): CSSProperties {
  const columns: [key: string, width: number][] = [
    [ID_COLUMN_KEY, widths[ID_COLUMN_KEY] ?? TABLE_COLUMNS.ID_WIDTH],
    [TITLE_COLUMN_KEY, widths[TITLE_COLUMN_KEY] ?? TABLE_COLUMNS.TITLE_WIDTH],
    ...fields.map((field): [string, number] => [field.id, widths[field.id] ?? defaultWidth(field)]),
  ];
  const properties = Object.fromEntries(
    columns.map(([key, width]) => [columnWidthProperty(key), `${width}px`]),
  );
  const total = columns.map(([key]) => `var(${columnWidthProperty(key)})`).join(" + ");
  return { ...properties, minWidth: `calc(${CHROME_WIDTH}px + ${total})` };
}
