import React, { useMemo } from "react";
import { StyleSheet } from "react-native";
import {
  ClockCountdown,
  Diamond,
  Globe,
  Lightning,
  User,
  UserCircleDashed,
} from "phosphor-react-native";
import type { Icon as PhosphorIcon } from "phosphor-react-native";
import type { TaskFilterGroup } from "@uniffy/proto/projects/v1/projects_pb";
import { BottomSheet } from "@shared/components/BottomSheet";
import { SheetHeader } from "@shared/components/SheetHeader";
import { SheetScroll } from "@shared/components/SheetScroll";
import { SheetSection, SheetChip } from "@shared/components/SheetSection";
import { Avatar } from "@shared/components/Avatar";
import { Button } from "@shared/components/Button";
import { ListGroup } from "@shared/components/ListGroup";
import { ListRow } from "@shared/components/ListRow";
import { useTheme } from "@shared/hooks/useTheme";
import { useDirectory } from "@shared/directory/useDirectory";
import { useAuth } from "@core/providers/AuthContext";
import { SPACE } from "@theme/tokens";
import { PriorityGlyph } from "@features/projects/components/PriorityGlyph";
import { StatusGlyph } from "@features/projects/components/StatusGlyph";
import { TASK_TYPES } from "@features/projects/taskTypes";
import {
  activeFacetCount,
  applyFacets,
  clearAdvanced,
  readFacets,
  toggleFlag,
  toggleId,
} from "@features/projects/viewFacets";
import type { DuePreset, IdChoice, IdFacet, TaskFacets } from "@features/projects/viewFacets";
import type {
  PlainSelectOption,
  SerializedSprint,
  SerializedTask,
  SerializedTaskTag,
} from "@features/projects/projectsSerializer";

const DUE_PRESETS: { value: DuePreset; label: string }[] = [
  { value: "overdue", label: "Overdue" },
  { value: "today", label: "Today" },
  { value: "thisWeek", label: "This week" },
  { value: "next7Days", label: "Next 7 days" },
  { value: "none", label: "No date" },
];

/**
 * Edits the open view's filter. People, tags and epics come from the project's tasks rather than
 * the org directory or the tag index - offering ones this project never uses only ever yields an
 * empty list. Conditions built on the web that the sheet cannot show stay applied and are
 * summarized in one chip that can clear them.
 */
export function TaskFilterSheet({
  visible,
  onClose,
  filter,
  onChange,
  tasks,
  statusOptions,
  priorityOptions,
  sprints,
}: {
  visible: boolean;
  onClose: () => void;
  filter: TaskFilterGroup | undefined;
  onChange: (filter: TaskFilterGroup | undefined) => void;
  /** Every task of the project, not just the filtered ones. */
  tasks: SerializedTask[];
  statusOptions: PlainSelectOption[];
  priorityOptions: PlainSelectOption[];
  sprints: SerializedSprint[];
}) {
  const T = useTheme();
  const { user } = useAuth();
  const { facets, advancedCount } = useMemo(() => readFacets(filter), [filter]);

  const personIds = useMemo(() => {
    const assignees = new Set<string>();
    const creators = new Set<string>();
    for (const task of tasks) {
      for (const id of task.assigneeIds) if (id !== user?.id) assignees.add(id);
      if (task.ownerId && task.ownerId !== user?.id) creators.add(task.ownerId);
    }
    return { assignees: [...assignees], creators: [...creators] };
  }, [tasks, user?.id]);
  // The sheet stays mounted while closed, and names nobody sees are not worth a request.
  const shownIds = useMemo(
    () => (visible ? [...personIds.assignees, ...personIds.creators] : []),
    [visible, personIds],
  );
  const { byId } = useDirectory(shownIds);
  const people = useMemo(() => {
    const byName = (a: string, b: string) =>
      (byId.get(a)?.name ?? "").localeCompare(byId.get(b)?.name ?? "");
    return {
      assignees: [...personIds.assignees].sort(byName),
      creators: [...personIds.creators].sort(byName),
    };
  }, [personIds, byId]);

  const tags = useMemo(() => {
    const byTagId = new Map<string, SerializedTaskTag>();
    for (const task of tasks) for (const tag of task.tags) byTagId.set(tag.id, tag);
    return [...byTagId.values()].sort((a, b) => a.name.localeCompare(b.name));
  }, [tasks]);

  const epics = useMemo(
    () =>
      tasks
        .filter((task) => task.taskType === "epic")
        .sort((a, b) => a.title.localeCompare(b.title)),
    [tasks],
  );

  const openSprints = useMemo(
    () =>
      sprints
        .filter((sprint) => sprint.status !== "closed" || facets.ids.sprint.ids.includes(sprint.id))
        .sort((a, b) => a.sortOrder - b.sortOrder),
    [sprints, facets.ids.sprint.ids],
  );

  const write = (next: TaskFacets) => onChange(applyFacets(filter, next));
  const setChoice = (facet: IdFacet, choice: IdChoice) =>
    write({ ...facets, ids: { ...facets.ids, [facet]: choice } });
  const toggle = (facet: IdFacet, id: string) => setChoice(facet, toggleId(facets.ids[facet], id));
  const flag = (facet: IdFacet, name: "me" | "empty" | "active") =>
    setChoice(facet, toggleFlag(facets.ids[facet], name));

  const count = activeFacetCount(facets) + advancedCount;

  const personChip = (facet: IdFacet, id: string) => {
    const subject = byId.get(id);
    return (
      <SheetChip
        key={id}
        label={subject?.name ?? "Unknown"}
        selected={facets.ids[facet].ids.includes(id)}
        onPress={() => toggle(facet, id)}
      >
        <Avatar name={subject?.name ?? "?"} avatarUrl={subject?.avatarUrl} size={22} />
      </SheetChip>
    );
  };

  const mark = (Icon: PhosphorIcon, selected: boolean) => (
    <Icon
      key={selected ? "on" : "off"}
      size={18}
      color={selected ? T.accentText : T.textDim}
      weight={selected ? "fill" : "regular"}
    />
  );

  return (
    <BottomSheet visible={visible} onClose={onClose}>
      <SheetHeader
        title="Filter tasks"
        actions={[
          ...(count > 0
            ? [
                {
                  label: "Clear filters",
                  onPress: () => onChange(undefined),
                  tone: "muted" as const,
                },
              ]
            : []),
          { label: "Done", onPress: onClose },
        ]}
      />

      <SheetScroll showsVerticalScrollIndicator={false} contentContainerStyle={styles.content}>
        {advancedCount > 0 ? (
          <ListGroup style={styles.advanced}>
            <ListRow
              icon={Globe}
              title={`${advancedCount} condition${advancedCount === 1 ? "" : "s"} from the web`}
              subtitle="Stay on until you clear them"
              trailing={
                <Button
                  kind="plain"
                  size="small"
                  label="Clear"
                  onPress={() => onChange(clearAdvanced(filter))}
                />
              }
            />
          </ListGroup>
        ) : null}

        <SheetSection title="Status">
          {statusOptions.map((opt) => (
            <SheetChip
              key={opt.id}
              label={opt.label}
              tint={opt.color}
              selected={facets.ids.status.ids.includes(opt.id)}
              onPress={() => toggle("status", opt.id)}
            >
              <StatusGlyph status={opt} size={18} />
            </SheetChip>
          ))}
        </SheetSection>

        <SheetSection title="Priority">
          {priorityOptions.map((opt) => (
            <SheetChip
              key={opt.id}
              label={opt.label}
              tint={opt.color}
              selected={facets.ids.priority.ids.includes(opt.id)}
              onPress={() => toggle("priority", opt.id)}
            >
              <PriorityGlyph priority={opt} size={16} />
            </SheetChip>
          ))}
        </SheetSection>

        <SheetSection title="Assignee">
          <SheetChip
            label="Me"
            selected={facets.ids.assignee.me}
            onPress={() => flag("assignee", "me")}
          >
            {mark(User, facets.ids.assignee.me)}
          </SheetChip>
          <SheetChip
            label="Unassigned"
            selected={facets.ids.assignee.empty}
            onPress={() => flag("assignee", "empty")}
          >
            {mark(UserCircleDashed, facets.ids.assignee.empty)}
          </SheetChip>
          {people.assignees.map((id) => personChip("assignee", id))}
        </SheetSection>

        <SheetSection title="Creator">
          <SheetChip
            label="Me"
            selected={facets.ids.creator.me}
            onPress={() => flag("creator", "me")}
          >
            {mark(User, facets.ids.creator.me)}
          </SheetChip>
          {people.creators.map((id) => personChip("creator", id))}
        </SheetSection>

        {tags.length > 0 && (
          <SheetSection title="Tags">
            {tags.map((tag) => (
              <SheetChip
                key={tag.id}
                label={tag.name}
                tint={tag.color}
                selected={facets.ids.tags.ids.includes(tag.id)}
                onPress={() => toggle("tags", tag.id)}
              />
            ))}
          </SheetSection>
        )}

        <SheetSection title="Type">
          {TASK_TYPES.map((type) => {
            const selected = facets.ids.taskType.ids.includes(type.value);
            return (
              <SheetChip
                key={type.value}
                label={type.label}
                selected={selected}
                onPress={() => toggle("taskType", type.value)}
              >
                {mark(type.Icon, selected)}
              </SheetChip>
            );
          })}
        </SheetSection>

        <SheetSection title="Sprint">
          <SheetChip
            label="Active sprint"
            tint={T.green}
            selected={facets.ids.sprint.active}
            onPress={() => flag("sprint", "active")}
          />
          <SheetChip
            label="Backlog"
            selected={facets.ids.sprint.empty}
            onPress={() => flag("sprint", "empty")}
          />
          {openSprints.map((sprint) => (
            <SheetChip
              key={sprint.id}
              label={sprint.name}
              selected={facets.ids.sprint.ids.includes(sprint.id)}
              onPress={() => toggle("sprint", sprint.id)}
            />
          ))}
        </SheetSection>

        <SheetSection title="Due">
          {DUE_PRESETS.map((preset) => {
            const selected = facets.due === preset.value;
            return (
              <SheetChip
                key={preset.value}
                label={preset.label}
                tint={preset.value === "overdue" ? T.red : undefined}
                selected={selected}
                onPress={() => write({ ...facets, due: selected ? null : preset.value })}
              >
                {preset.value === "overdue" ? (
                  <ClockCountdown size={18} color={selected ? T.red : T.textDim} />
                ) : null}
              </SheetChip>
            );
          })}
        </SheetSection>

        <SheetSection title="Milestone">
          <SheetChip
            label="Milestones only"
            selected={facets.milestone}
            onPress={() => write({ ...facets, milestone: !facets.milestone })}
          >
            {mark(Diamond, facets.milestone)}
          </SheetChip>
        </SheetSection>

        {epics.length > 0 && (
          <SheetSection title="In epic">
            {epics.map((epic) => {
              const selected = facets.ids.epic.ids.includes(epic.id);
              return (
                <SheetChip
                  key={epic.id}
                  label={epic.title}
                  selected={selected}
                  onPress={() => toggle("epic", epic.id)}
                >
                  {mark(Lightning, selected)}
                </SheetChip>
              );
            })}
          </SheetSection>
        )}
      </SheetScroll>
    </BottomSheet>
  );
}

const styles = StyleSheet.create({
  content: { paddingTop: SPACE.xs },
  advanced: { marginBottom: SPACE.xl },
});
