import React, { useMemo, useState } from "react";
import { StyleSheet } from "react-native";
import { BottomSheet } from "@shared/components/BottomSheet";
import { ErrorState } from "@shared/components/ErrorState";
import { LoadingState } from "@shared/components/LoadingState";
import { SheetHeader } from "@shared/components/SheetHeader";
import { SheetSearchBar } from "@shared/components/SheetSearchBar";
import { SheetRow } from "@shared/components/SheetRow";
import { SheetScroll } from "@shared/components/SheetScroll";
import { SheetSectionLabel } from "@shared/components/SheetSection";
import { NoMatches } from "@shared/components/NoMatches";
import { GUTTER, SPACE } from "@theme/tokens";
import { StatusGlyph } from "@features/projects/components/StatusGlyph";
import { getTaskTypeConfig } from "@features/projects/taskTypes";
import { getOptionById } from "@features/projects/projectsSerializer";
import { hasNumber } from "@features/projects/taskFilters";
import type { PlainSelectOption, SerializedTask } from "@features/projects/projectsSerializer";
import { rankBlockerCandidates } from "@features/projects/blockerCandidates";
import type { ProjectTasks } from "@features/projects/useProjects";

/**
 * Picks other tasks in the same project - one for a parent, many for blockers.
 * `excludeIds` keeps a task from selecting itself; for a parent it should also
 * carry the task's descendants, since re-parenting onto one would cycle.
 * `rankAgainst` groups the list by how related each task is to that task
 * (same parent, same epic, recently updated), the order blockers are found in.
 */
export function TaskPickerSheet({
  visible,
  onClose,
  title,
  projectSlug,
  project,
  excludeIds,
  selectedIds,
  statusOptions,
  onToggle,
  multi = false,
  allowNone = false,
  rankAgainst,
}: {
  visible: boolean;
  onClose: () => void;
  title: string;
  projectSlug: string;
  project: ProjectTasks;
  excludeIds: string[];
  selectedIds: string[];
  statusOptions: PlainSelectOption[];
  onToggle: (taskId: string | null) => void;
  multi?: boolean;
  allowNone?: boolean;
  rankAgainst?: SerializedTask;
}) {
  const { tasks, complete, failed, retry } = project;
  const [query, setQuery] = useState("");

  const results = useMemo(() => {
    const trimmed = query.trim().toLowerCase();
    return tasks
      .filter((t) => !excludeIds.includes(t.id))
      .filter((t) => !trimmed || t.title.toLowerCase().includes(trimmed) || hasNumber(t, trimmed))
      .sort((a, b) => {
        const aSel = selectedIds.includes(a.id) ? 0 : 1;
        const bSel = selectedIds.includes(b.id) ? 0 : 1;
        return aSel - bSel || a.title.localeCompare(b.title);
      });
  }, [tasks, excludeIds, query, selectedIds]);

  const sections = useMemo(() => {
    if (!rankAgainst) return [{ key: "all", label: null, tasks: results }];
    const selected = results.filter((t) => selectedIds.includes(t.id));
    const ranked = rankBlockerCandidates(rankAgainst, tasks, {
      query,
      excludeIds: [...excludeIds, ...selectedIds],
    });
    return [
      ...(selected.length > 0 ? [{ key: "selected", label: "Selected", tasks: selected }] : []),
      ...ranked,
    ];
  }, [rankAgainst, results, tasks, query, excludeIds, selectedIds]);
  const byId = useMemo(() => new Map(tasks.map((t) => [t.id, t])), [tasks]);
  const isEmpty = sections.every((section) => section.tasks.length === 0);

  const choose = (taskId: string | null) => {
    onToggle(taskId);
    if (!multi) onClose();
  };

  return (
    <BottomSheet visible={visible} onClose={onClose}>
      <SheetHeader
        title={title}
        actions={multi ? [{ label: "Done", onPress: onClose }] : undefined}
      />

      <SheetSearchBar value={query} onChangeText={setQuery} placeholder="Search tasks" />

      <SheetScroll>
        {allowNone && (
          <SheetRow
            title="None"
            muted
            selected={selectedIds.length === 0}
            onPress={() => choose(null)}
          />
        )}

        {sections.map((section) => (
          <React.Fragment key={section.key}>
            {section.label && <SheetSectionLabel title={section.label} style={styles.section} />}
            {section.tasks.map((task) => {
              const { label } = getTaskTypeConfig(task.taskType);
              const parent = rankAgainst && task.parentId ? byId.get(task.parentId) : undefined;
              return (
                <SheetRow
                  key={task.id}
                  title={task.title}
                  subtitle={`${projectSlug}-${task.number}, ${parent ? `${label} in ${parent.title}` : label}`}
                  leading={<StatusGlyph status={getOptionById(statusOptions, task.status)} />}
                  selected={selectedIds.includes(task.id)}
                  onPress={() => choose(task.id)}
                />
              );
            })}
          </React.Fragment>
        ))}

        {!isEmpty ? null : complete ? (
          <NoMatches />
        ) : failed ? (
          <ErrorState title="Tasks could not be loaded" onRetry={retry} />
        ) : (
          <LoadingState rows={4} leading="none" />
        )}
      </SheetScroll>
    </BottomSheet>
  );
}

const styles = StyleSheet.create({
  section: { paddingHorizontal: GUTTER, paddingTop: SPACE.md, paddingBottom: SPACE.xs },
});
