import React, { useMemo, useState } from "react";
import { StyleSheet, View } from "react-native";
import { create } from "@bufbuild/protobuf";
import {
  FieldType,
  SortDirection,
  TaskPseudoField as Pseudo,
  TaskSortSchema,
} from "@uniffy/proto/projects/v1/projects_pb";
import type { TaskFieldRef, ViewDefinition } from "@uniffy/proto/projects/v1/projects_pb";
import { BottomSheet } from "@shared/components/BottomSheet";
import { ChoiceSheet } from "@shared/components/ChoiceSheet";
import { ListGroup } from "@shared/components/ListGroup";
import { ListRow } from "@shared/components/ListRow";
import { SegmentedControl } from "@shared/components/SegmentedControl";
import { SheetHeader } from "@shared/components/SheetHeader";
import { SheetScroll } from "@shared/components/SheetScroll";
import { ToggleRow } from "@shared/components/ToggleRow";
import { GUTTER, SPACE } from "@theme/tokens";
import {
  ASSIGNEE_FIELD_ID,
  DUE_DATE_FIELD_ID,
  PRIORITY_FIELD_ID,
  START_DATE_FIELD_ID,
  STATUS_FIELD_ID,
  TITLE_FIELD_ID,
} from "@features/projects/projectsSerializer";
import type {
  SerializedFieldDefinition,
  SerializedViewLayout,
} from "@features/projects/projectsSerializer";
import {
  dimensionKey,
  dimensionOf,
  groupByFor,
  groupDimensions,
} from "@features/projects/taskGrouping";
import {
  fieldRef,
  fieldRefKey,
  isDescending,
  pseudoRef,
  withGroupBy,
  withSort,
} from "@features/projects/viewDefinition";

const DIRECTIONS = [
  { value: "ascending", label: "Ascending" },
  { value: "descending", label: "Descending" },
] as const;

const MANUAL = "manual";

const SORTABLE_CUSTOM_TYPES: ReadonlySet<FieldType> = new Set([
  FieldType.TEXT,
  FieldType.NUMBER,
  FieldType.SINGLE_SELECT,
  FieldType.DATE,
  FieldType.PERSON,
]);

function sortFields(
  fields: readonly SerializedFieldDefinition[],
): { ref: TaskFieldRef; label: string }[] {
  const builtIn = [
    { ref: fieldRef(TITLE_FIELD_ID), label: "Title" },
    { ref: fieldRef(STATUS_FIELD_ID), label: "Status" },
    { ref: fieldRef(PRIORITY_FIELD_ID), label: "Priority" },
    { ref: fieldRef(ASSIGNEE_FIELD_ID), label: "Assignee" },
    { ref: fieldRef(DUE_DATE_FIELD_ID), label: "Due date" },
    { ref: fieldRef(START_DATE_FIELD_ID), label: "Start date" },
    { ref: pseudoRef(Pseudo.CREATED_AT), label: "Created" },
    { ref: pseudoRef(Pseudo.UPDATED_AT), label: "Updated" },
    { ref: pseudoRef(Pseudo.COMPLETED_AT), label: "Completed" },
    { ref: pseudoRef(Pseudo.ESTIMATED_MINUTES), label: "Estimate" },
    { ref: pseudoRef(Pseudo.NUMBER), label: "ID" },
  ];
  const custom = fields
    .filter((field) => !field.isSystem && SORTABLE_CUSTOM_TYPES.has(field.type))
    .map((field) => ({ ref: fieldRef(field.id), label: field.name }));
  return [...builtIn, ...custom];
}

/**
 * Grouping (table only) and the sort of the open view. The phone sorts by one field; picking one
 * replaces a multi-key sort built on the web, which the sheet says before it happens.
 */
export function TaskDisplaySheet({
  visible,
  onClose,
  layout,
  definition,
  onChange,
  fields,
}: {
  visible: boolean;
  onClose: () => void;
  layout: SerializedViewLayout;
  definition: ViewDefinition;
  onChange: (definition: ViewDefinition) => void;
  fields: SerializedFieldDefinition[];
}) {
  const [picking, setPicking] = useState<"group" | "sort" | null>(null);
  const options = useMemo(() => sortFields(fields), [fields]);
  const dimensions = useMemo(() => groupDimensions(fields), [fields]);

  const primary = definition.sort[0];
  const primaryKey = primary ? fieldRefKey(primary.field) : MANUAL;
  const sortChoices = [
    { value: MANUAL, label: "Manual order" },
    ...options.map(({ ref, label }) => ({ value: fieldRefKey(ref), label })),
  ];
  const extraKeys = Math.max(0, definition.sort.length - 1);
  const descending = primary ? isDescending(primary.direction) : false;

  const groupBy = definition.groupBy;
  const current = dimensionOf(groupBy, fields);
  // A grouping the phone cannot draw leaves the table on status, and says so.
  const unsupportedGroup = !!groupBy && !current;
  const currentKey = current ? dimensionKey(current) : "status";

  const setSort = (ref: TaskFieldRef | null, direction: SortDirection) =>
    onChange(withSort(definition, ref ? [create(TaskSortSchema, { field: ref, direction })] : []));

  const setDirection = (direction: SortDirection) =>
    onChange(
      withSort(definition, [
        create(TaskSortSchema, { field: primary?.field, direction }),
        ...definition.sort.slice(1),
      ]),
    );

  return (
    <BottomSheet visible={visible} onClose={onClose}>
      <SheetHeader
        title={layout === "table" ? "Group and sort" : "Sort"}
        actions={[{ label: "Done", onPress: onClose }]}
      />

      <SheetScroll showsVerticalScrollIndicator={false} contentContainerStyle={styles.content}>
        {layout === "table" ? (
          <ListGroup
            footer={
              unsupportedGroup
                ? "This view is grouped on the web by a field the phone does not group by, so it is shown by status here."
                : undefined
            }
          >
            <ListRow
              title="Group by"
              value={
                dimensions.find((option) => dimensionKey(option.dimension) === currentKey)?.label
              }
              chevron
              onPress={() => setPicking("group")}
            />
            <ToggleRow
              label="Hide empty groups"
              value={!!groupBy?.hideEmpty}
              onValueChange={(hideEmpty) => {
                const next = groupByFor(current ?? { kind: "status" }, groupBy);
                next.hideEmpty = hideEmpty;
                onChange(withGroupBy(definition, next));
              }}
            />
          </ListGroup>
        ) : null}

        <ListGroup
          footer={
            extraKeys > 0
              ? `Then ${extraKeys} more sort key${extraKeys === 1 ? "" : "s"} from the web. Picking a field here sorts by that field alone.`
              : undefined
          }
        >
          <ListRow
            title="Sort by"
            value={
              sortChoices.find((choice) => choice.value === primaryKey)?.label ??
              "A field from the web"
            }
            chevron
            onPress={() => setPicking("sort")}
          />
        </ListGroup>

        {primary ? (
          <View style={styles.direction}>
            <SegmentedControl
              items={DIRECTIONS}
              value={descending ? "descending" : "ascending"}
              onChange={(direction) =>
                setDirection(direction === "descending" ? SortDirection.DESC : SortDirection.ASC)
              }
              accessibilityLabel="Direction"
            />
          </View>
        ) : null}
      </SheetScroll>

      <ChoiceSheet
        visible={picking === "group"}
        onClose={() => setPicking(null)}
        title="Group by"
        choices={dimensions.map(({ dimension, label }) => ({
          value: dimensionKey(dimension),
          label,
        }))}
        value={unsupportedGroup ? undefined : currentKey}
        onSelect={(key) => {
          const option = dimensions.find(({ dimension }) => dimensionKey(dimension) === key);
          if (!option || (!unsupportedGroup && key === currentKey)) return;
          onChange(withGroupBy(definition, groupByFor(option.dimension, groupBy)));
        }}
      />
      <ChoiceSheet
        visible={picking === "sort"}
        onClose={() => setPicking(null)}
        title="Sort by"
        choices={sortChoices}
        value={primaryKey}
        onSelect={(key) => {
          const option = options.find(({ ref }) => fieldRefKey(ref) === key);
          setSort(option?.ref ?? null, primary?.direction ?? SortDirection.ASC);
        }}
      />
    </BottomSheet>
  );
}

const styles = StyleSheet.create({
  content: { gap: SPACE.lg, paddingTop: SPACE.sm, paddingBottom: SPACE.lg },
  direction: { marginHorizontal: GUTTER },
});
