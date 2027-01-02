import React from "react";
import { NamePromptSheet } from "@shared/components/NamePromptSheet";
import type { SerializedView } from "@features/projects/projectsSerializer";
import { TaskDisplaySheet } from "@features/projects/components/TaskDisplaySheet";
import { TaskFilterSheet } from "@features/projects/components/TaskFilterSheet";
import type { ProjectDetailState } from "@features/projects/useProjectDetailState";
import { withFilter } from "@features/projects/viewDefinition";

export type ProjectSheet =
  | { kind: "filter" }
  | { kind: "display" }
  | { kind: "saveAs" }
  | { kind: "rename"; view: SerializedView };

/** The sheets that change the open view of a project. */
export function ProjectSheets({
  state,
  sheet,
  onClose,
}: {
  state: ProjectDetailState;
  sheet: ProjectSheet | null;
  onClose: () => void;
}) {
  const { views, definition } = state;
  const renamed = sheet?.kind === "rename" ? sheet.view : null;
  return (
    <>
      <TaskFilterSheet
        visible={sheet?.kind === "filter"}
        onClose={onClose}
        filter={definition.filter}
        onChange={(filter) => views.editDraft(withFilter(definition, filter))}
        tasks={state.tasks}
        statusOptions={state.statusOptions}
        priorityOptions={state.priorityOptions}
        sprints={state.sprints}
      />

      <TaskDisplaySheet
        visible={sheet?.kind === "display"}
        onClose={onClose}
        layout={state.layout}
        definition={definition}
        onChange={views.editDraft}
        fields={state.fields}
      />

      <NamePromptSheet
        visible={sheet?.kind === "saveAs" || renamed !== null}
        title={renamed ? "Rename view" : "Save as a personal view"}
        cta={renamed ? "Rename" : "Save"}
        initialName={renamed?.name ?? (views.active ? `${views.active.name} (copy)` : "")}
        placeholder="View name"
        pending={views.saving}
        onClose={onClose}
        onSubmit={(name) => {
          if (renamed) views.rename(renamed, name, onClose);
          else void views.saveAsNew(name, onClose);
        }}
      />
    </>
  );
}
