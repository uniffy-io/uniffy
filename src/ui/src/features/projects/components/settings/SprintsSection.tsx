import { useState, useMemo, useEffect } from "react";
import { Plus } from "@phosphor-icons/react";
import { useAppDispatch, useAppSelector } from "@/app/hooks";
import { EmptyCard, SettingGroup } from "@/components/ui/settings";
import { PageHeader, PageContainer, PageSection } from "@/components/ui/page";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { DatePicker } from "@/components/ui/date-picker";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { formatDateShort } from "@/shared/utils/dateFormatting";
import { selectSprintsForProject } from "@/features/projects/store/sprintsSlice";
import {
  fetchSprints,
  createSprint,
  updateSprint,
  deleteSprint,
  startSprint,
  completeSprint,
} from "@/features/projects/store/sprintsThunks";
import { RowActions } from "@/features/projects/components/settings/RowActions";
import type { Project, Sprint } from "@/features/projects/types";

interface SprintsSectionProps {
  project: Project;
}

export function SprintsSection({ project }: SprintsSectionProps) {
  const dispatch = useAppDispatch();
  const sprints = useAppSelector(selectSprintsForProject(project.id));

  const [showClosed, setShowClosed] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [isCreating, setIsCreating] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<Sprint | null>(null);
  const [startTarget, setStartTarget] = useState<Sprint | null>(null);
  const [completeTarget, setCompleteTarget] = useState<Sprint | null>(null);

  useEffect(() => {
    dispatch(fetchSprints(project.id));
  }, [dispatch, project.id]);

  const { activeSprint, plannedSprints, closedSprints } = useMemo(() => {
    const active = sprints.find((s) => s.status === "active") ?? null;
    const planned = sprints.filter((s) => s.status === "planned");
    const closed = sprints.filter((s) => s.status === "closed");
    return { activeSprint: active, plannedSprints: planned, closedSprints: closed };
  }, [sprints]);

  return (
    <PageContainer>
      <PageHeader title="Sprints">
        <Button size="md" disabled={isCreating} onClick={() => setIsCreating(true)}>
          <Plus size={16} />
          New sprint
        </Button>
      </PageHeader>

      {activeSprint && (
        <PageSection title="Active sprint">
          <SettingGroup>
            <SprintRow
              sprint={activeSprint}
              isEditing={editingId === activeSprint.id}
              onStartEdit={() => setEditingId(activeSprint.id)}
              onEndEdit={() => setEditingId(null)}
              onDelete={() => setDeleteTarget(activeSprint)}
              onComplete={() => setCompleteTarget(activeSprint)}
              projectId={project.id}
              hasActiveSprint={true}
            />
          </SettingGroup>
        </PageSection>
      )}

      <PageSection title="Planned sprints" count={plannedSprints.length}>
        {plannedSprints.length === 0 && !isCreating ? (
          <EmptyCard title="No planned sprints" />
        ) : (
          <SettingGroup>
            {plannedSprints.map((sprint) => (
              <SprintRow
                key={sprint.id}
                sprint={sprint}
                isEditing={editingId === sprint.id}
                onStartEdit={() => setEditingId(sprint.id)}
                onEndEdit={() => setEditingId(null)}
                onDelete={() => setDeleteTarget(sprint)}
                onStart={() => setStartTarget(sprint)}
                projectId={project.id}
                hasActiveSprint={!!activeSprint}
              />
            ))}
            {isCreating && (
              <CreateSprintInline
                projectId={project.id}
                onCancel={() => setIsCreating(false)}
                onCreated={() => setIsCreating(false)}
              />
            )}
          </SettingGroup>
        )}
      </PageSection>

      {closedSprints.length > 0 && (
        <PageSection
          title="Closed sprints"
          count={closedSprints.length}
          actions={
            <Button variant="ghost" size="md" onClick={() => setShowClosed(!showClosed)}>
              {showClosed ? "Hide" : "Show"}
            </Button>
          }
        >
          {showClosed && (
            <SettingGroup>
              {closedSprints.map((sprint) => (
                <SprintRow
                  key={sprint.id}
                  sprint={sprint}
                  isEditing={editingId === sprint.id}
                  onStartEdit={() => setEditingId(sprint.id)}
                  onEndEdit={() => setEditingId(null)}
                  onDelete={() => setDeleteTarget(sprint)}
                  projectId={project.id}
                  hasActiveSprint={!!activeSprint}
                  readOnly
                />
              ))}
            </SettingGroup>
          )}
        </PageSection>
      )}

      <ConfirmDialog
        isOpen={!!deleteTarget}
        onClose={() => setDeleteTarget(null)}
        onConfirm={async () => {
          if (!deleteTarget) return;
          await dispatch(deleteSprint({ sprintId: deleteTarget.id, projectId: project.id }));
          setDeleteTarget(null);
        }}
        title="Delete sprint"
        message={
          deleteTarget
            ? `Are you sure you want to delete "${deleteTarget.name}"? All ${deleteTarget.taskCount} task${deleteTarget.taskCount === 1 ? "" : "s"} in this sprint will be moved back to the backlog.`
            : ""
        }
        confirmLabel="Delete sprint"
        variant="danger"
      />

      <ConfirmDialog
        isOpen={!!startTarget}
        onClose={() => setStartTarget(null)}
        onConfirm={async () => {
          if (!startTarget) return;
          await dispatch(
            startSprint({
              id: startTarget.id,
              startDate: startTarget.startDate || undefined,
              endDate: startTarget.endDate || undefined,
            }),
          );
          setStartTarget(null);
        }}
        title="Start sprint"
        message={
          startTarget
            ? `Start "${startTarget.name}"? This will make it the active sprint for the project. Only one sprint can be active at a time.`
            : ""
        }
        confirmLabel="Start sprint"
      />

      <ConfirmDialog
        isOpen={!!completeTarget}
        onClose={() => setCompleteTarget(null)}
        onConfirm={async () => {
          if (!completeTarget) return;
          await dispatch(completeSprint(completeTarget.id));
          setCompleteTarget(null);
        }}
        title="Complete sprint"
        message={
          completeTarget
            ? `Mark "${completeTarget.name}" as complete? ${
                completeTarget.taskCount - completeTarget.completedTaskCount > 0
                  ? `${completeTarget.taskCount - completeTarget.completedTaskCount} incomplete task${completeTarget.taskCount - completeTarget.completedTaskCount === 1 ? "" : "s"} will remain in this sprint.`
                  : "All tasks are done."
              }`
            : ""
        }
        confirmLabel="Complete sprint"
      />
    </PageContainer>
  );
}

interface SprintRowProps {
  sprint: Sprint;
  projectId: string;
  isEditing: boolean;
  hasActiveSprint: boolean;
  onStartEdit: () => void;
  onEndEdit: () => void;
  onDelete: () => void;
  onStart?: () => void;
  onComplete?: () => void;
  readOnly?: boolean;
}

function SprintRow({
  sprint,
  isEditing,
  hasActiveSprint,
  onStartEdit,
  onEndEdit,
  onDelete,
  onStart,
  onComplete,
  readOnly,
}: SprintRowProps) {
  const dispatch = useAppDispatch();
  const [name, setName] = useState(sprint.name);
  const [goal, setGoal] = useState(sprint.goal || "");
  const [startDate, setStartDate] = useState(sprint.startDate || "");
  const [endDate, setEndDate] = useState(sprint.endDate || "");
  const [isSaving, setIsSaving] = useState(false);

  // The row stays mounted when edit mode toggles, so each entry reseeds from the sprint.
  useEffect(() => {
    if (isEditing) {
      // eslint-disable-next-line react/react-compiler
      setName(sprint.name);
      setGoal(sprint.goal || "");
      setStartDate(sprint.startDate || "");
      setEndDate(sprint.endDate || "");
    }
  }, [isEditing, sprint]);

  const handleSave = async () => {
    if (!name.trim()) return;
    setIsSaving(true);
    try {
      await dispatch(
        updateSprint({
          id: sprint.id,
          name: name.trim(),
          goal: goal.trim(),
          startDate: startDate || null,
          endDate: endDate || null,
        }),
      ).unwrap();
      onEndEdit();
    } finally {
      setIsSaving(false);
    }
  };

  if (isEditing) {
    return (
      <div className="space-y-4 p-4 md:px-5">
        <SprintFields
          name={name}
          onNameChange={setName}
          goal={goal}
          onGoalChange={setGoal}
          startDate={startDate}
          onStartDateChange={setStartDate}
          endDate={endDate}
          onEndDateChange={setEndDate}
        />
        <div className="flex justify-end gap-2">
          <Button size="md" variant="ghost" onClick={onEndEdit} disabled={isSaving}>
            Cancel
          </Button>
          <Button size="md" onClick={handleSave} disabled={!name.trim()} loading={isSaving}>
            Save
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className="flex items-center gap-3 px-4 py-3 md:px-5">
      <div className="min-w-0 flex-1">
        <div className="truncate text-sm font-medium text-foreground">{sprint.name}</div>
        <div className="mt-0.5 line-clamp-2 text-sm text-muted-foreground sm:line-clamp-1">
          {[
            `${sprint.completedTaskCount} of ${sprint.taskCount} done`,
            sprint.startDate && sprint.endDate
              ? `${formatDateShort(sprint.startDate)} - ${formatDateShort(sprint.endDate)}`
              : "No dates",
            sprint.goal,
          ]
            .filter(Boolean)
            .join(" · ")}
        </div>
      </div>

      <RowActions
        name={sprint.name}
        onEdit={readOnly ? undefined : onStartEdit}
        onDelete={onDelete}
      />

      {sprint.status === "planned" && onStart && (
        <span title={hasActiveSprint ? "Complete the active sprint first" : undefined}>
          <Button size="md" variant="outline" onClick={onStart} disabled={hasActiveSprint}>
            Start
          </Button>
        </span>
      )}
      {sprint.status === "active" && onComplete && (
        <Button size="md" variant="outline" className="shrink-0" onClick={onComplete}>
          Complete
        </Button>
      )}
    </div>
  );
}

interface SprintFieldsProps {
  name: string;
  onNameChange: (value: string) => void;
  goal: string;
  onGoalChange: (value: string) => void;
  startDate: string;
  onStartDateChange: (value: string) => void;
  endDate: string;
  onEndDateChange: (value: string) => void;
  onEscape?: () => void;
}

function SprintFields({
  name,
  onNameChange,
  goal,
  onGoalChange,
  startDate,
  onStartDateChange,
  endDate,
  onEndDateChange,
  onEscape,
}: SprintFieldsProps) {
  return (
    <div className="grid grid-cols-2 gap-4">
      <Input
        value={name}
        onChange={(e) => onNameChange(e.target.value)}
        aria-label="Sprint name"
        placeholder="Sprint name"
        autoFocus
        onKeyDown={(e) => {
          if (e.key === "Escape") onEscape?.();
        }}
        className="col-span-2 sm:col-span-1"
      />
      <Input
        value={goal}
        onChange={(e) => onGoalChange(e.target.value)}
        aria-label="Sprint goal"
        placeholder="Goal (optional)"
        className="col-span-2 sm:col-span-1"
      />
      <div>
        <p className="mb-1 text-sm text-muted-foreground">Start date</p>
        <DatePicker value={startDate} onChange={onStartDateChange} />
      </div>
      <div>
        <p className="mb-1 text-sm text-muted-foreground">End date</p>
        <DatePicker value={endDate} onChange={onEndDateChange} />
      </div>
    </div>
  );
}

interface CreateSprintInlineProps {
  projectId: string;
  onCancel: () => void;
  onCreated: () => void;
}

function CreateSprintInline({ projectId, onCancel, onCreated }: CreateSprintInlineProps) {
  const dispatch = useAppDispatch();
  const [name, setName] = useState("");
  const [goal, setGoal] = useState("");
  const [startDate, setStartDate] = useState("");
  const [endDate, setEndDate] = useState("");
  const [isSubmitting, setIsSubmitting] = useState(false);

  const handleCreate = async () => {
    if (!name.trim()) return;
    setIsSubmitting(true);
    try {
      await dispatch(
        createSprint({
          projectId,
          name: name.trim(),
          goal: goal.trim() || undefined,
          startDate: startDate || null,
          endDate: endDate || null,
        }),
      ).unwrap();
      onCreated();
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div className="space-y-4 p-4 md:px-5">
      <SprintFields
        name={name}
        onNameChange={setName}
        goal={goal}
        onGoalChange={setGoal}
        startDate={startDate}
        onStartDateChange={setStartDate}
        endDate={endDate}
        onEndDateChange={setEndDate}
        onEscape={onCancel}
      />
      <div className="flex justify-end gap-2">
        <Button size="md" variant="ghost" onClick={onCancel} disabled={isSubmitting}>
          Cancel
        </Button>
        <Button size="md" onClick={handleCreate} disabled={!name.trim()} loading={isSubmitting}>
          Create sprint
        </Button>
      </div>
    </div>
  );
}
