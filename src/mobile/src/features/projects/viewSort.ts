import {
  FieldType,
  SortDirection,
  TaskPseudoField as Pseudo,
} from "@uniffy/proto/projects/v1/projects_pb";
import type { TaskFieldRef, TaskSort } from "@uniffy/proto/projects/v1/projects_pb";
import type {
  SerializedFieldDefinition,
  SerializedSprint,
  SerializedTask,
} from "@features/projects/projectsSerializer";
import { ancestorIdsOf, isTaskBlocked, type TaskRelations } from "@features/projects/taskRelations";
import { dayKeyOf, fieldValue, isEmptyValue, toIdList } from "@features/projects/viewFilter";

export interface SortContext {
  relations: TaskRelations;
  fieldsById: ReadonlyMap<string, Pick<SerializedFieldDefinition, "id" | "type" | "options">>;
  sprints: readonly Pick<SerializedSprint, "id">[];
  /** Task types in the order the pickers list them. */
  taskTypes: readonly string[];
  /** Undefined for a person who is not in the directory; the id itself sorts then. */
  nameOf: (subjectId: string) => string | undefined;
  timeZone: string;
}

type SortValue = number | string | null;
type Extractor = (task: SerializedTask) => SortValue;

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

export function byManualOrder(a: SerializedTask, b: SerializedTask): number {
  return a.sortOrder - b.sortOrder || a.number - b.number;
}

function rankIn(ids: readonly string[]): (id: string | undefined) => number | null {
  const ranks = new Map(ids.map((id, index) => [id, index]));
  return (id) => (id === undefined ? null : (ranks.get(id) ?? null));
}

function personName(value: unknown, ctx: SortContext): string | null {
  const [first] = toIdList(value);
  return first ? (ctx.nameOf(first) ?? first) : null;
}

function pseudoExtractor(pseudo: Pseudo, ctx: SortContext): Extractor {
  switch (pseudo) {
    case Pseudo.SPRINT: {
      const rank = rankIn(ctx.sprints.map((sprint) => sprint.id));
      return (task) => rank(task.sprintId);
    }
    case Pseudo.TASK_TYPE: {
      const rank = rankIn(ctx.taskTypes);
      return (task) => rank(task.taskType || "task");
    }
    case Pseudo.CREATOR:
      return (task) => personName(task.ownerId, ctx);
    case Pseudo.DEPTH:
      return (task) => ancestorIdsOf(task, ctx.relations.byId).length;
    case Pseudo.HAS_SUBTASKS:
      return (task) => Number(ctx.relations.childrenByParent.has(task.id));
    case Pseudo.IS_MILESTONE:
      return (task) => Number(task.isMilestone);
    case Pseudo.IS_BLOCKED:
      return (task) => Number(isTaskBlocked(task, ctx.relations.byId));
    case Pseudo.CREATED_AT:
      return (task) => task.createdAt ?? null;
    case Pseudo.UPDATED_AT:
      return (task) => task.updatedAt ?? null;
    case Pseudo.COMPLETED_AT:
      return (task) => task.completedAt ?? null;
    case Pseudo.ESTIMATED_MINUTES:
      return (task) => task.estimatedMinutes ?? null;
    case Pseudo.TIME_SPENT_MINUTES:
      return (task) => task.timeSpentMinutes ?? null;
    case Pseudo.NUMBER:
      return (task) => task.number;
    default:
      return () => null;
  }
}

/** A value whose option was deleted sorts with the empty ones, as the grouping shows it. */
function fieldExtractor(
  field: Pick<SerializedFieldDefinition, "id" | "type" | "options">,
  ctx: SortContext,
): Extractor {
  const orders = new Map(field.options.map((option) => [option.id, option.sortOrder]));
  return (task) => {
    const value = fieldValue(task, field.id);
    if (isEmptyValue(value)) return null;
    switch (field.type) {
      case FieldType.SINGLE_SELECT:
        return orders.get(String(value)) ?? null;
      case FieldType.MULTI_SELECT: {
        const known = toIdList(value).flatMap((id) => orders.get(id) ?? []);
        return known.length > 0 ? Math.min(...known) : null;
      }
      case FieldType.PERSON:
        return personName(value, ctx);
      case FieldType.NUMBER: {
        const number = Number(value);
        return Number.isNaN(number) ? null : number;
      }
      case FieldType.DATE:
        return dayKeyOf(String(value), ctx.timeZone);
      default:
        return String(value);
    }
  };
}

function extractorFor(ref: TaskFieldRef | undefined, ctx: SortContext): Extractor | null {
  if (ref?.ref.case === "pseudo") return pseudoExtractor(ref.ref.value, ctx);
  const field = ref?.ref.case === "fieldId" ? ctx.fieldsById.get(ref.ref.value) : undefined;
  return field ? fieldExtractor(field, ctx) : null;
}

/** Everyone whose name decides the order, so a sort by people works past the loaded directory. */
export function personSortIds(
  tasks: readonly SerializedTask[],
  keys: readonly TaskSort[],
  fieldsById: SortContext["fieldsById"],
): string[] {
  const readers = keys.flatMap(({ field: ref }): ((task: SerializedTask) => unknown)[] => {
    if (ref?.ref.case === "pseudo") {
      return ref.ref.value === Pseudo.CREATOR ? [(task) => task.ownerId] : [];
    }
    const field = ref?.ref.case === "fieldId" ? fieldsById.get(ref.ref.value) : undefined;
    return field?.type === FieldType.PERSON ? [(task) => fieldValue(task, field.id)] : [];
  });
  if (readers.length === 0) return [];
  const ids = new Set<string>();
  for (const task of tasks) {
    for (const read of readers) {
      const [first] = toIdList(read(task));
      if (first) ids.add(first);
    }
  }
  return [...ids];
}

/** Empty values come last in both directions. */
function compareValues(a: SortValue, b: SortValue, direction: SortDirection): number {
  if (a === null || b === null) return Number(a === null) - Number(b === null);
  const comparison =
    typeof a === "number" && typeof b === "number" ? a - b : collator.compare(String(a), String(b));
  return direction === SortDirection.DESC ? -comparison : comparison;
}

/** By each key in turn, then in manual order. Keys on a deleted field are ignored. */
export function sortTasks(
  tasks: readonly SerializedTask[],
  keys: readonly TaskSort[],
  ctx: SortContext,
): SerializedTask[] {
  const active = keys.flatMap(({ field, direction }) => {
    const extract = extractorFor(field, ctx);
    return extract ? [{ extract, direction }] : [];
  });
  if (active.length === 0) return [...tasks].sort(byManualOrder);

  return tasks
    .map((task) => ({ task, values: active.map(({ extract }) => extract(task)) }))
    .sort((a, b) => {
      for (const [index, { direction }] of active.entries()) {
        const comparison = compareValues(a.values[index], b.values[index], direction);
        if (comparison !== 0) return comparison;
      }
      return byManualOrder(a.task, b.task);
    })
    .map(({ task }) => task);
}
