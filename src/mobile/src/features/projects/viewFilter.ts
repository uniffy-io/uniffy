import {
  FieldType,
  FilterLogic,
  RelativeDateAnchor,
  TaskFilterOperator as Op,
  TaskPseudoField as Pseudo,
} from "@uniffy/proto/projects/v1/projects_pb";
import type {
  TaskFieldRef,
  TaskFilterCondition,
  TaskFilterDate,
  TaskFilterGroup,
  TaskFilterIdSet,
  TaskFilterNode,
} from "@uniffy/proto/projects/v1/projects_pb";
import type { WeekStartDay } from "@core/datetimePrefs";
import { zonedDayKey } from "@shared/lib/zonedTime";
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
  SerializedTask,
} from "@features/projects/projectsSerializer";
import { ancestorIdsOf, isTaskBlocked, type TaskRelations } from "@features/projects/taskRelations";

/**
 * Evaluates a view's filter over the synced tasks. The web evaluator and the server's SQL are held
 * to the same case file, `view_filter_cases.json`, so a view shows the same tasks everywhere.
 */
export interface FilterContext {
  relations: TaskRelations;
  fieldsById: ReadonlyMap<string, Pick<SerializedFieldDefinition, "id" | "type">>;
  currentUserId: string | null;
  activeSprintId: string | null;
  /** The viewer's calendar day, YYYY-MM-DD; relative dates and timestamps resolve against it. */
  today: string;
  timeZone: string;
  weekStartsOn: WeekStartDay;
}

type ValueKind = "ids" | "text" | "number" | "date" | "boolean" | "reference";

const FIELD_KINDS: ReadonlyMap<FieldType, ValueKind> = new Map([
  [FieldType.TEXT, "text"],
  [FieldType.NUMBER, "number"],
  [FieldType.SINGLE_SELECT, "ids"],
  [FieldType.MULTI_SELECT, "ids"],
  [FieldType.PERSON, "ids"],
  [FieldType.DATE, "date"],
  [FieldType.REFERENCE, "reference"],
]);

const PSEUDO_KINDS: ReadonlyMap<Pseudo, ValueKind> = new Map([
  [Pseudo.TAGS, "ids"],
  [Pseudo.SPRINT, "ids"],
  [Pseudo.TASK_TYPE, "ids"],
  [Pseudo.CREATOR, "ids"],
  [Pseudo.PARENT, "ids"],
  [Pseudo.EPIC, "ids"],
  [Pseudo.BLOCKED_BY, "ids"],
  [Pseudo.HAS_SUBTASKS, "boolean"],
  [Pseudo.IS_MILESTONE, "boolean"],
  [Pseudo.IS_BLOCKED, "boolean"],
  [Pseudo.DEPTH, "number"],
  [Pseudo.ESTIMATED_MINUTES, "number"],
  [Pseudo.TIME_SPENT_MINUTES, "number"],
  [Pseudo.NUMBER, "number"],
  [Pseudo.CREATED_AT, "date"],
  [Pseudo.UPDATED_AT, "date"],
  [Pseudo.COMPLETED_AT, "date"],
]);

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

export function isEmptyValue(value: unknown): boolean {
  return (
    value === null ||
    value === undefined ||
    value === "" ||
    (Array.isArray(value) && value.length === 0)
  );
}

/** People and options arrive as an id list or, for single-value fields, a bare id. */
export function toIdList(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value.filter((id): id is string => typeof id === "string" && id.length > 0);
  }
  return typeof value === "string" && value.length > 0 ? [value] : [];
}

/** A plain date names its day; a moment falls on the day the viewer's zone has at that time. */
export function dayKeyOf(value: string, timeZone: string): string {
  return DATE_ONLY.test(value) ? value : zonedDayKey(value, timeZone);
}

/** Raw value of a built-in or custom field. Custom values travel JSON-encoded. */
export function fieldValue(task: SerializedTask, fieldId: string): unknown {
  switch (fieldId) {
    case TITLE_FIELD_ID:
      return task.title;
    case STATUS_FIELD_ID:
      return task.status;
    case PRIORITY_FIELD_ID:
      return task.priority;
    case ASSIGNEE_FIELD_ID:
      return task.assigneeIds;
    case START_DATE_FIELD_ID:
      return task.startDate;
    case DUE_DATE_FIELD_ID:
      return task.dueDate;
  }
  const raw = task.fieldValues[fieldId];
  if (raw === undefined) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return raw;
  }
}

function pseudoValue(task: SerializedTask, pseudo: Pseudo, ctx: FilterContext): unknown {
  switch (pseudo) {
    case Pseudo.TAGS:
      return task.tags.map((tag) => tag.id);
    case Pseudo.SPRINT:
      return task.sprintId;
    case Pseudo.TASK_TYPE:
      return task.taskType || "task";
    case Pseudo.CREATOR:
      return task.ownerId;
    case Pseudo.PARENT:
      return task.parentId;
    case Pseudo.EPIC:
      return [task.id, ...ancestorIdsOf(task, ctx.relations.byId)].filter(
        (id) => ctx.relations.byId.get(id)?.taskType === "epic",
      );
    case Pseudo.HAS_SUBTASKS:
      return ctx.relations.childrenByParent.has(task.id);
    case Pseudo.DEPTH:
      return ancestorIdsOf(task, ctx.relations.byId).length;
    case Pseudo.IS_MILESTONE:
      return task.isMilestone;
    case Pseudo.IS_BLOCKED:
      return isTaskBlocked(task, ctx.relations.byId);
    case Pseudo.BLOCKED_BY:
      return task.blockedByTaskIds;
    case Pseudo.CREATED_AT:
      return task.createdAt;
    case Pseudo.UPDATED_AT:
      return task.updatedAt;
    case Pseudo.COMPLETED_AT:
      return task.completedAt;
    case Pseudo.ESTIMATED_MINUTES:
      return task.estimatedMinutes;
    case Pseudo.TIME_SPENT_MINUTES:
      return task.timeSpentMinutes;
    case Pseudo.NUMBER:
      return task.number;
    default:
      return null;
  }
}

function addDays(dayKey: string, days: number): string {
  const date = new Date(`${dayKey}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

/** Day arithmetic runs on UTC midnights so a DST change never shifts a relative date. */
function resolveDate(
  date: TaskFilterDate | undefined,
  { today, weekStartsOn }: Pick<FilterContext, "today" | "weekStartsOn">,
): string | null {
  if (date?.value.case === "fixed") return date.value.value;
  if (date?.value.case !== "relative") return null;
  const { anchor, offsetDays } = date.value.value;
  const [year, month] = today.split("-").map(Number);
  switch (anchor) {
    case RelativeDateAnchor.START_OF_WEEK:
    case RelativeDateAnchor.END_OF_WEEK: {
      const weekday = new Date(`${today}T00:00:00Z`).getUTCDay();
      const start = addDays(today, -((weekday - weekStartsOn + 7) % 7));
      const day = anchor === RelativeDateAnchor.START_OF_WEEK ? start : addDays(start, 6);
      return addDays(day, offsetDays);
    }
    case RelativeDateAnchor.START_OF_MONTH:
      return addDays(`${today.slice(0, 7)}-01`, offsetDays);
    case RelativeDateAnchor.END_OF_MONTH: {
      const last = new Date(Date.UTC(year, month, 0)).toISOString().slice(0, 10);
      return addDays(last, offsetDays);
    }
    default:
      return addDays(today, offsetDays);
  }
}

function wantedIds(set: TaskFilterIdSet, ctx: FilterContext): string[] {
  const ids = [...set.ids];
  if (set.includeCurrentUser && ctx.currentUserId) ids.push(ctx.currentUserId);
  if (set.includeActiveSprint && ctx.activeSprintId) ids.push(ctx.activeSprintId);
  return ids;
}

function matchesIds(have: string[], condition: TaskFilterCondition, ctx: FilterContext): boolean {
  const value = condition.value?.value;
  if (value?.case !== "ids") return true;
  const wanted = wantedIds(value.value, ctx);
  const anyOf =
    (value.value.includeEmpty && have.length === 0) || wanted.some((id) => have.includes(id));
  switch (condition.operator) {
    case Op.IS:
    case Op.IS_ANY_OF:
      return anyOf;
    case Op.IS_NOT:
    case Op.IS_NONE_OF:
      return !anyOf;
    case Op.IS_ALL_OF:
      return wanted.length > 0 && wanted.every((id) => have.includes(id));
    default:
      return true;
  }
}

function matchesText(raw: unknown, condition: TaskFilterCondition): boolean {
  const value = condition.value?.value;
  if (value?.case !== "text") return true;
  const have = typeof raw === "string" ? raw.toLowerCase() : "";
  const wanted = value.value.trim().toLowerCase();
  switch (condition.operator) {
    case Op.CONTAINS:
      return have.includes(wanted);
    case Op.NOT_CONTAINS:
      return !have.includes(wanted);
    case Op.IS:
      return have.trim() === wanted;
    case Op.IS_NOT:
      return have.trim() !== wanted;
    default:
      return true;
  }
}

function matchesNumber(raw: unknown, condition: TaskFilterCondition): boolean {
  const have = isEmptyValue(raw) ? NaN : Number(raw);
  const value = condition.value?.value;
  if (condition.operator === Op.IS_NOT) {
    return value?.case !== "number" || Number.isNaN(have) || have !== value.value;
  }
  if (Number.isNaN(have)) return false;
  switch (condition.operator) {
    case Op.IS:
      return value?.case === "number" && have === value.value;
    case Op.GREATER_THAN:
      return value?.case === "number" && have > value.value;
    case Op.LESS_THAN:
      return value?.case === "number" && have < value.value;
    case Op.BETWEEN:
      return value?.case === "numberRange" && have >= value.value.min && have <= value.value.max;
    default:
      return true;
  }
}

function matchesDate(raw: unknown, condition: TaskFilterCondition, ctx: FilterContext): boolean {
  if (typeof raw !== "string" || !raw) return false;
  const have = dayKeyOf(raw, ctx.timeZone);
  const value = condition.value?.value;
  if (condition.operator === Op.BETWEEN) {
    if (value?.case !== "dateRange") return true;
    const start = resolveDate(value.value.start, ctx);
    const end = resolveDate(value.value.end, ctx);
    return start === null || end === null || (have >= start && have <= end);
  }
  const wanted = value?.case === "date" ? resolveDate(value.value, ctx) : null;
  if (wanted === null) return true;
  switch (condition.operator) {
    case Op.IS:
      return have === wanted;
    case Op.BEFORE:
      return have < wanted;
    case Op.AFTER:
      return have > wanted;
    case Op.ON_OR_BEFORE:
      return have <= wanted;
    case Op.ON_OR_AFTER:
      return have >= wanted;
    default:
      return true;
  }
}

function kindOf(ref: TaskFieldRef, ctx: FilterContext): ValueKind | undefined {
  if (ref.ref.case === "pseudo") return PSEUDO_KINDS.get(ref.ref.value);
  const field = ref.ref.case === "fieldId" ? ctx.fieldsById.get(ref.ref.value) : undefined;
  return field && FIELD_KINDS.get(field.type);
}

/**
 * Negative operators (is not, is none of, does not contain) match a task with no value, the way a
 * person reads "not X". A condition on a field the project no longer has matches nothing.
 */
function matchesCondition(
  task: SerializedTask,
  condition: TaskFilterCondition,
  ctx: FilterContext,
): boolean {
  const ref = condition.field;
  const kind = ref && kindOf(ref, ctx);
  if (!kind) return false;
  const raw =
    ref.ref.case === "pseudo"
      ? pseudoValue(task, ref.ref.value, ctx)
      : fieldValue(task, ref.ref.value ?? "");

  if (condition.operator === Op.IS_EMPTY) return isEmptyValue(raw);
  if (condition.operator === Op.IS_NOT_EMPTY) return !isEmptyValue(raw);

  switch (kind) {
    case "ids":
      return matchesIds(toIdList(raw), condition, ctx);
    case "text":
      return matchesText(raw, condition);
    case "number":
      return matchesNumber(raw, condition);
    case "date":
      return matchesDate(raw, condition, ctx);
    case "boolean": {
      const value = condition.value?.value;
      return value?.case !== "flag" || Boolean(raw) === value.value;
    }
    case "reference":
      return true;
  }
}

function matchesGroup(task: SerializedTask, group: TaskFilterGroup, ctx: FilterContext): boolean {
  if (group.nodes.length === 0) return true;
  const matches = ({ node }: TaskFilterNode): boolean => {
    if (node.case === "group") return matchesGroup(task, node.value, ctx);
    return node.case !== "condition" || matchesCondition(task, node.value, ctx);
  };
  return group.logic === FilterLogic.OR ? group.nodes.some(matches) : group.nodes.every(matches);
}

export function filterTasks(
  tasks: readonly SerializedTask[],
  filter: TaskFilterGroup | undefined,
  ctx: FilterContext,
): SerializedTask[] {
  if (!filter || filter.nodes.length === 0) return [...tasks];
  return tasks.filter((task) => matchesGroup(task, filter, ctx));
}
