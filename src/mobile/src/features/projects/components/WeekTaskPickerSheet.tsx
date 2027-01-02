import React, { useState } from "react";
import { StyleSheet, View } from "react-native";
import { MagnifyingGlass } from "phosphor-react-native";
import { BottomSheet } from "@shared/components/BottomSheet";
import { EmptyState } from "@shared/components/EmptyState";
import { ErrorState } from "@shared/components/ErrorState";
import { LoadingState } from "@shared/components/LoadingState";
import { NoMatches } from "@shared/components/NoMatches";
import { SheetHeader } from "@shared/components/SheetHeader";
import { SheetSearchBar } from "@shared/components/SheetSearchBar";
import { SheetRow } from "@shared/components/SheetRow";
import { SheetScroll } from "@shared/components/SheetScroll";
import { SheetSectionLabel } from "@shared/components/SheetSection";
import { useDebouncedValue } from "@shared/hooks/useDebouncedValue";
import { GUTTER, SPACE } from "@theme/tokens";
import { startsTaskKey } from "@features/projects/taskKey";
import { getTaskTypeConfig } from "@features/projects/taskTypes";
import { useTaskSearch, type TaskHit } from "@features/projects/useMyTime";

const SEARCH_DEBOUNCE_MS = 250;

export interface PickedTask {
  id: string;
  title: string;
  /** Unknown for a search hit; the entry the server returns names it. */
  projectId: string | null;
  /** "MOB-26" */
  code?: string;
}

function Group({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <View>
      <SheetSectionLabel title={title} style={styles.group} />
      {children}
    </View>
  );
}

/** The week's tasks and the internal ones up front; anything else through search. */
export function WeekTaskPickerSheet({
  visible,
  onClose,
  weekTasks,
  internalTasks,
  onPick,
}: {
  visible: boolean;
  onClose: () => void;
  weekTasks: PickedTask[];
  internalTasks: PickedTask[];
  onPick: (task: PickedTask) => void;
}) {
  const [query, setQuery] = useState("");
  const debounced = useDebouncedValue(query, SEARCH_DEBOUNCE_MS);
  const search = useTaskSearch(debounced);
  const searching = query.trim().length > 0;
  const loaded = [...weekTasks, ...internalTasks];
  const byKey = loaded.filter(
    (task, index) =>
      task.code &&
      startsTaskKey(query, task.code) &&
      loaded.findIndex(({ id }) => id === task.id) === index,
  );
  const hits = (search.data ?? []).filter((hit) => !byKey.some((task) => task.id === hit.id));

  // The sheet resets its search on the way in so a reopened picker starts clean.
  const [open, setOpen] = useState(false);
  if (visible && !open) {
    setOpen(true);
    setQuery("");
  }
  if (!visible && open) setOpen(false);

  const choose = (task: PickedTask) => onPick(task);

  // The code, type and project tell apart tasks that share a title.
  const hitRow = (hit: TaskHit) => {
    const type = getTaskTypeConfig(hit.type);
    const subtitle = [hit.code, type.label, hit.projectName].filter(Boolean).join(", ");
    return (
      <SheetRow
        key={hit.id}
        icon={type.Icon}
        title={hit.title}
        subtitle={subtitle}
        onPress={() =>
          choose({ id: hit.id, title: hit.title, projectId: null, code: hit.code ?? undefined })
        }
      />
    );
  };

  const row = (task: PickedTask) => (
    <SheetRow key={task.id} title={task.title} subtitle={task.code} onPress={() => choose(task)} />
  );

  return (
    <BottomSheet visible={visible} onClose={onClose}>
      <SheetHeader title="Pick a task" />
      <SheetSearchBar value={query} onChangeText={setQuery} placeholder="Search tasks" />
      <SheetScroll>
        {searching ? (
          <>
            {byKey.map(row)}
            {hits.length > 0 ? (
              hits.map(hitRow)
            ) : byKey.length > 0 ? null : search.isPending ? (
              <LoadingState rows={4} leading="none" />
            ) : search.isError ? (
              <ErrorState onRetry={() => void search.refetch()} />
            ) : (
              <NoMatches />
            )}
          </>
        ) : (
          <>
            {weekTasks.length > 0 && <Group title="This week">{weekTasks.map(row)}</Group>}
            {internalTasks.length > 0 && <Group title="Internal">{internalTasks.map(row)}</Group>}
            {weekTasks.length === 0 && internalTasks.length === 0 && (
              <EmptyState
                icon={MagnifyingGlass}
                title="Which task?"
                text="Search for the one you worked on."
              />
            )}
          </>
        )}
      </SheetScroll>
    </BottomSheet>
  );
}

const styles = StyleSheet.create({
  group: { paddingHorizontal: GUTTER, paddingTop: SPACE.md, paddingBottom: SPACE.xs },
});
