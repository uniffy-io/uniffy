import {
  FilterLogic,
  TaskFilterOperator,
  TaskPseudoField,
} from "@uniffy/proto/projects/v1/projects_pb";
import { projectsApi } from "@features/projects/projectsApi";
import {
  taskToPlain,
  type SerializedProject,
  type SerializedTask,
} from "@features/projects/projectsSerializer";
import { pseudoRef } from "@features/projects/viewDefinition";

export interface TaskKey {
  slug: string;
  number: number;
}

/** Reads a whole key such as MOB-26, typed in any case. */
export function parseTaskKey(text: string): TaskKey | null {
  const match = /^([a-z][a-z0-9]{1,4})-(\d{1,9})$/i.exec(text.trim());
  return match ? { slug: match[1].toUpperCase(), number: Number(match[2]) } : null;
}

/** Whether the text is the start of a key, from the whole project part on. */
export function startsTaskKey(text: string, code: string): boolean {
  const typed = text.trim().toUpperCase();
  return typed.length >= code.lastIndexOf("-") && code.toUpperCase().startsWith(typed);
}

/** The task a key names. The search index knows titles and texts, but no keys. */
export async function findTaskByKey(
  organizationId: string,
  key: TaskKey,
  projects: readonly Pick<SerializedProject, "id" | "slug">[],
  listTasks: typeof projectsApi.listTasks,
  signal?: AbortSignal,
): Promise<SerializedTask | null> {
  const project = projects.find(({ slug }) => slug.toUpperCase() === key.slug);
  if (!project) return null;
  const { tasks } = await listTasks(
    {
      organizationId,
      projectId: project.id,
      limit: 1,
      filter: {
        logic: FilterLogic.AND,
        nodes: [
          {
            node: {
              case: "condition",
              value: {
                field: pseudoRef(TaskPseudoField.NUMBER),
                operator: TaskFilterOperator.IS,
                value: { value: { case: "number", value: key.number } },
              },
            },
          },
        ],
      },
    },
    { signal },
  );
  return tasks[0] ? taskToPlain(tasks[0]) : null;
}
