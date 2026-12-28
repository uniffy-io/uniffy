import { useState, useRef, useEffect, useCallback } from "react";
import { Plus, Check, DotsSixVertical } from "@phosphor-icons/react";
import { useAppDispatch } from "@/app/hooks";
import { cn } from "@/shared/utils/cn";
import { EmptyCard, SettingGroup } from "@/components/ui/settings";
import { PageHeader, PageContainer } from "@/components/ui/page";
import { Select } from "@/components/ui/select";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Input } from "@/components/ui/input";
import {
  countTasksInStatus,
  deleteStatusThunk,
  updateFieldThunk,
} from "@/features/projects/store/projectsThunks";
import { updateFieldDefinition } from "@/features/projects/store/projectsSlice";
import { RowActions } from "@/features/projects/components/settings/RowActions";
import { SYSTEM_FIELD_IDS } from "@/features/projects/types";
import { requiredStatusHint } from "@/features/projects/utils/statusSemantics";
import type { Project, SelectOption } from "@/features/projects/types";
import { STATUS_SWATCHES, statusPaint } from "@/features/projects/utils/statusPaint";
import { randomUUID } from "@/shared/utils/uuid";

interface StatusesSectionProps {
  project: Project;
}

interface StatusToDelete {
  status: SelectOption;
  /** Live tasks that use it, as the server counts them. */
  count: number;
  capped: boolean;
}

// Colours default to the status's slot on the brand axis; the swatch row while editing overrides
// one status, and the reset action puts every status back on its slot.
export function StatusesSection({ project }: StatusesSectionProps) {
  const dispatch = useAppDispatch();
  const statusField = project.fieldDefinitions.find((f) => f.id === SYSTEM_FIELD_IDS.STATUS);
  const initialOptions = statusField?.config.options || [];

  const [items, setItems] = useState<SelectOption[]>([...initialOptions]);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draftLabel, setDraftLabel] = useState("");
  const [newLabel, setNewLabel] = useState("");
  const [isAdding, setIsAdding] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<StatusToDelete | null>(null);
  const [migrationTargetId, setMigrationTargetId] = useState<string>("");

  const editInputRef = useRef<HTMLInputElement>(null);
  const newInputRef = useRef<HTMLInputElement>(null);

  const [dragIndex, setDragIndex] = useState<number | null>(null);
  const [dragOverIndex, setDragOverIndex] = useState<number | null>(null);

  useEffect(() => {
    const field = project.fieldDefinitions.find((f) => f.id === SYSTEM_FIELD_IDS.STATUS);
    const opts = field?.config.options || [];
    // The list is reordered and edited locally before it is persisted, so it needs its own copy.
    // eslint-disable-next-line react/react-compiler
    setItems([...opts]);
  }, [project.fieldDefinitions]);

  useEffect(() => {
    if (editingId) {
      editInputRef.current?.focus();
    } else if (isAdding) {
      newInputRef.current?.focus();
    }
  }, [editingId, isAdding]);

  const persistOptions = useCallback(
    (newItems: SelectOption[]) => {
      if (!statusField) return;
      const updatedConfig = { ...statusField.config, options: newItems };

      dispatch(
        updateFieldDefinition({
          projectId: project.id,
          fieldId: SYSTEM_FIELD_IDS.STATUS,
          changes: { config: updatedConfig },
        }),
      );

      dispatch(
        updateFieldThunk({
          projectId: project.id,
          fieldId: SYSTEM_FIELD_IDS.STATUS,
          updates: { config: updatedConfig },
        }),
      );
    },
    [dispatch, project.id, statusField],
  );

  const handleUpdateItem = (id: string, updates: Partial<SelectOption>) => {
    const newItems = items.map((item) => (item.id === id ? { ...item, ...updates } : item));
    setItems(newItems);
    persistOptions(newItems);
  };

  /** Saves the open name draft; an empty one is dropped. */
  const commitLabel = () => {
    const label = draftLabel.trim();
    const item = items.find((candidate) => candidate.id === editingId);
    setEditingId(null);
    if (item && label && label !== item.label) handleUpdateItem(item.id, { label });
  };

  const startEdit = (item: SelectOption) => {
    commitLabel();
    setDraftLabel(item.label);
    setEditingId(item.id);
  };

  // An empty colour asks the backend for the status's slot on the brand axis; the saved field
  // definition comes back filled and replaces this list.
  const handleResetColors = () => {
    const newItems = items.map((item) => ({ ...item, color: "" }));
    setItems(newItems);
    persistOptions(newItems);
  };

  const requestDelete = async (status: SelectOption) => {
    const use = await dispatch(countTasksInStatus({ projectId: project.id, statusId: status.id }));
    if (!countTasksInStatus.fulfilled.match(use)) return;
    setMigrationTargetId(items.find((item) => item.id !== status.id)?.id ?? "");
    setDeleteTarget({ status, ...use.payload });
  };

  const handleDeleteConfirm = () => {
    if (!deleteTarget) return;
    void dispatch(
      deleteStatusThunk({
        projectId: project.id,
        statusId: deleteTarget.status.id,
        moveToStatusId: deleteTarget.count > 0 ? migrationTargetId : null,
      }),
    );
    setDeleteTarget(null);
  };

  const handleAddNew = () => {
    if (!newLabel.trim()) return;
    const maxSortOrder = items.reduce((max, item) => Math.max(max, item.sortOrder), -1);
    // Empty colour: the backend assigns the new slot on the brand axis when it saves.
    const newOption: SelectOption = {
      id: `status_${randomUUID().slice(0, 8)}`,
      label: newLabel.trim(),
      color: "",
      sortOrder: maxSortOrder + 1,
    };
    const newItems = [...items, newOption];
    setItems(newItems);
    persistOptions(newItems);
    setNewLabel("");
    setIsAdding(false);
  };

  const handleDragStart = (index: number) => {
    setDragIndex(index);
  };

  const handleDragOver = (e: React.DragEvent, index: number) => {
    e.preventDefault();
    setDragOverIndex(index);
  };

  const handleDrop = (index: number) => {
    if (dragIndex === null || dragIndex === index) {
      setDragIndex(null);
      setDragOverIndex(null);
      return;
    }
    const reordered = [...items];
    const [moved] = reordered.splice(dragIndex, 1);
    reordered.splice(index, 0, moved);
    const withSortOrder = reordered.map((item, i) => ({ ...item, sortOrder: i }));
    setItems(withSortOrder);
    persistOptions(withSortOrder);
    setDragIndex(null);
    setDragOverIndex(null);
  };

  return (
    <PageContainer>
      <PageHeader title="Statuses">
        <Button variant="outline" size="md" onClick={handleResetColors}>
          Reset colors
        </Button>
        <Button size="md" disabled={isAdding} onClick={() => setIsAdding(true)}>
          <Plus size={16} />
          Add status
        </Button>
      </PageHeader>

      {items.length === 0 && !isAdding ? (
        <EmptyCard title="No statuses yet" />
      ) : (
        <SettingGroup>
          {items.map((item, index) => (
            <div
              key={item.id}
              draggable={editingId !== item.id}
              onDragStart={() => handleDragStart(index)}
              onDragOver={(e) => handleDragOver(e, index)}
              onDrop={() => handleDrop(index)}
              onDragEnd={() => {
                setDragIndex(null);
                setDragOverIndex(null);
              }}
              className={cn(
                "flex items-center gap-3 px-4 py-2.5 transition-colors first:rounded-t-xl last:rounded-b-xl md:px-5",
                dragOverIndex === index &&
                  dragIndex !== null &&
                  dragIndex !== index &&
                  "bg-primary/5",
                dragIndex === index && "opacity-50",
              )}
            >
              {editingId === item.id ? (
                <>
                  <div
                    className="h-4 w-4 shrink-0 rounded-full"
                    style={{ background: statusPaint(items, item.id).gradient }}
                  />
                  <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-2">
                    <Input
                      ref={editInputRef}
                      className="h-8 min-w-40 flex-1 px-2"
                      aria-label="Status name"
                      value={draftLabel}
                      onChange={(e) => setDraftLabel(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" && draftLabel.trim()) commitLabel();
                        if (e.key === "Escape") setEditingId(null);
                      }}
                    />
                    <div className="flex shrink-0 items-center gap-1.5">
                      {STATUS_SWATCHES.map((c) => (
                        <button
                          key={c}
                          type="button"
                          title={c}
                          aria-label={`Color ${c}`}
                          onClick={() => handleUpdateItem(item.id, { color: c })}
                          className={cn(
                            "h-5 w-5 rounded-full transition-transform hover:scale-110",
                            item.color.toLowerCase() === c &&
                              "ring-2 ring-offset-1 ring-offset-surface ring-primary",
                          )}
                          style={{ backgroundColor: c }}
                        />
                      ))}
                    </div>
                  </div>
                  <Button
                    variant="ghost"
                    size="icon"
                    onClick={commitLabel}
                    disabled={!draftLabel.trim()}
                    aria-label="Done"
                    title="Done"
                    className="shrink-0 text-primary"
                  >
                    <Check size={16} />
                  </Button>
                </>
              ) : (
                <>
                  <DotsSixVertical
                    size={16}
                    className="shrink-0 cursor-grab text-subtle-foreground"
                  />
                  <div
                    className="h-4 w-4 shrink-0 rounded-full"
                    style={{ background: statusPaint(items, item.id).gradient }}
                  />
                  <span className="min-w-0 flex-1 truncate text-sm font-medium text-foreground">
                    {item.label}
                  </span>
                  <RowActions
                    name={item.label}
                    onEdit={() => startEdit(item)}
                    onDelete={items.length > 1 ? () => void requestDelete(item) : undefined}
                    deleteBlockedReason={requiredStatusHint(item)}
                  />
                </>
              )}
            </div>
          ))}

          {isAdding && (
            <div className="flex flex-wrap items-center justify-end gap-2 p-4 md:px-5">
              <Input
                ref={newInputRef}
                type="text"
                aria-label="Status name"
                placeholder="Status name"
                value={newLabel}
                onChange={(e) => setNewLabel(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") handleAddNew();
                  if (e.key === "Escape") setIsAdding(false);
                }}
                className="min-w-40 flex-1 basis-60"
              />
              <div className="flex gap-2">
                <Button size="md" variant="ghost" onClick={() => setIsAdding(false)}>
                  Cancel
                </Button>
                <Button size="md" onClick={handleAddNew} disabled={!newLabel.trim()}>
                  Add
                </Button>
              </div>
            </div>
          )}
        </SettingGroup>
      )}

      <ConfirmDialog
        isOpen={!!deleteTarget}
        onClose={() => setDeleteTarget(null)}
        onConfirm={handleDeleteConfirm}
        title="Delete status"
        message={
          <div className="space-y-3">
            <p>
              {deleteTarget?.count === 0
                ? `No task uses "${deleteTarget.status.label}".`
                : deleteTarget?.count === 1
                  ? `1 task uses "${deleteTarget.status.label}". It moves to the status you pick.`
                  : `${deleteTarget?.count.toLocaleString()}${deleteTarget?.capped ? "+" : ""} tasks use "${deleteTarget?.status.label}". They move to the status you pick.`}
            </p>
            {(deleteTarget?.count ?? 0) > 0 && (
              <div>
                <p className="mb-1 text-sm text-muted-foreground">Move tasks to</p>
                <Select
                  value={migrationTargetId}
                  onChange={setMigrationTargetId}
                  options={items
                    .filter((i) => i.id !== deleteTarget?.status.id)
                    .map((i) => ({ value: i.id, label: i.label }))}
                  ariaLabel="Move tasks to"
                  className="w-full"
                  triggerClassName="w-full"
                />
              </div>
            )}
          </div>
        }
        confirmLabel="Delete status"
        variant="danger"
      />
    </PageContainer>
  );
}
