import { useState, useRef, useCallback } from "react";
import {
  Plus,
  X,
  DotsSixVertical,
  TextT,
  Hash,
  CaretDown,
  ListChecks,
  CalendarBlank,
  User,
  Link,
} from "@phosphor-icons/react";
import { useAppDispatch } from "@/app/hooks";
import { cn } from "@/shared/utils/cn";
import { EmptyCard, SettingGroup } from "@/components/ui/settings";
import { PageHeader, PageContainer, PageSection } from "@/components/ui/page";
import { StatusPill } from "@/components/ui/status-pill";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { ToggleSwitch } from "@/components/ui/toggle-switch";
import {
  createFieldThunk,
  updateFieldThunk,
  deleteFieldThunk,
  reorderFieldsThunk,
} from "@/features/projects/store/projectsThunks";
import { RowActions } from "@/features/projects/components/settings/RowActions";
import { SYSTEM_FIELD_IDS } from "@/features/projects/types";
import type { Project, FieldDefinition, FieldType, SelectOption } from "@/features/projects/types";

const SYSTEM_IDS: Set<string> = new Set(Object.values(SYSTEM_FIELD_IDS));

const FIELD_TYPES: { type: FieldType; label: string; icon: React.ElementType }[] = [
  { type: "text", label: "Text", icon: TextT },
  { type: "number", label: "Number", icon: Hash },
  { type: "single_select", label: "Select", icon: CaretDown },
  { type: "multi_select", label: "Multi select", icon: ListChecks },
  { type: "date", label: "Date", icon: CalendarBlank },
  { type: "person", label: "Person", icon: User },
  { type: "reference", label: "Reference", icon: Link },
];

const DEFAULT_OPTION_COLORS = [
  "#3b82f6",
  "#22c55e",
  "#f59e0b",
  "#ef4444",
  "#8b5cf6",
  "#ec4899",
  "#06b6d4",
  "#f97316",
  "#14b8a6",
  "#6b7280",
];

function getFieldTypeConfig(type: FieldType) {
  return FIELD_TYPES.find((t) => t.type === type) || FIELD_TYPES[0];
}

interface CustomFieldsSectionProps {
  project: Project;
}

export function CustomFieldsSection({ project }: CustomFieldsSectionProps) {
  const dispatch = useAppDispatch();
  const customFields = project.fieldDefinitions.filter((f) => !f.isSystem && !SYSTEM_IDS.has(f.id));
  const systemFields = project.fieldDefinitions.filter((f) => f.isSystem || SYSTEM_IDS.has(f.id));

  const [isCreating, setIsCreating] = useState(false);
  const [newName, setNewName] = useState("");
  const [newType, setNewType] = useState<FieldType>("text");
  const [newRequired, setNewRequired] = useState(false);
  const [newOptions, setNewOptions] = useState<SelectOption[]>([]);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const newNameRef = useRef<HTMLInputElement>(null);

  const [editingId, setEditingId] = useState<string | null>(null);
  const [editName, setEditName] = useState("");
  const [editRequired, setEditRequired] = useState(false);
  const [editOptions, setEditOptions] = useState<SelectOption[]>([]);
  const editNameRef = useRef<HTMLInputElement>(null);

  const [deleteTarget, setDeleteTarget] = useState<FieldDefinition | null>(null);

  const [dragIndex, setDragIndex] = useState<number | null>(null);
  const [dragOverIndex, setDragOverIndex] = useState<number | null>(null);

  // The compiler wants the setState functions listed; React guarantees their identity is stable.
  // eslint-disable-next-line react/react-compiler
  const resetCreateForm = useCallback(() => {
    setNewName("");
    setNewType("text");
    setNewRequired(false);
    setNewOptions([]);
    setIsCreating(false);
  }, []);

  const handleCreate = async () => {
    if (!newName.trim()) return;
    setIsSubmitting(true);
    try {
      const field: Omit<FieldDefinition, "id" | "projectId" | "createdAt" | "updatedAt"> = {
        name: newName.trim(),
        type: newType,
        isRequired: newRequired,
        isSystem: false,
        sortOrder: customFields.length,
        config:
          newType === "single_select" || newType === "multi_select"
            ? { options: newOptions.filter((o) => o.label.trim()) }
            : {},
      };
      await dispatch(createFieldThunk({ projectId: project.id, field })).unwrap();
      resetCreateForm();
    } finally {
      setIsSubmitting(false);
    }
  };

  const addNewOption = () => {
    const color = DEFAULT_OPTION_COLORS[newOptions.length % DEFAULT_OPTION_COLORS.length];
    setNewOptions([
      ...newOptions,
      { id: `opt_${Date.now()}`, label: "", color, sortOrder: newOptions.length },
    ]);
  };

  const startEdit = (field: FieldDefinition) => {
    setEditingId(field.id);
    setEditName(field.name);
    setEditRequired(field.isRequired);
    setEditOptions(field.config.options ? [...field.config.options] : []);
    setTimeout(() => editNameRef.current?.focus(), 50);
  };

  const saveEdit = async () => {
    if (!editingId || !editName.trim()) return;
    const field = customFields.find((f) => f.id === editingId);
    if (!field) return;

    const updates: Partial<FieldDefinition> = {
      name: editName.trim(),
      isRequired: editRequired,
    };
    if (field.type === "single_select" || field.type === "multi_select") {
      updates.config = {
        ...field.config,
        options: editOptions.filter((o) => o.label.trim()),
      };
    }

    await dispatch(updateFieldThunk({ projectId: project.id, fieldId: editingId, updates }));
    setEditingId(null);
  };

  const cancelEdit = () => {
    setEditingId(null);
  };

  const addEditOption = () => {
    const color = DEFAULT_OPTION_COLORS[editOptions.length % DEFAULT_OPTION_COLORS.length];
    setEditOptions([
      ...editOptions,
      { id: `opt_${Date.now()}`, label: "", color, sortOrder: editOptions.length },
    ]);
  };

  const handleDeleteConfirm = async () => {
    if (!deleteTarget) return;
    await dispatch(deleteFieldThunk({ projectId: project.id, fieldId: deleteTarget.id }));
    setDeleteTarget(null);
  };

  const handleDragStart = (index: number) => setDragIndex(index);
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
    const reordered = [...customFields];
    const [moved] = reordered.splice(dragIndex, 1);
    reordered.splice(index, 0, moved);
    void dispatch(
      reorderFieldsThunk({ projectId: project.id, fieldIds: reordered.map((field) => field.id) }),
    );
    setDragIndex(null);
    setDragOverIndex(null);
  };

  return (
    <PageContainer>
      <PageHeader title="Custom fields">
        <Button
          size="md"
          disabled={isCreating}
          onClick={() => {
            setIsCreating(true);
            setTimeout(() => newNameRef.current?.focus(), 50);
          }}
        >
          <Plus size={16} />
          Add field
        </Button>
      </PageHeader>

      {customFields.length === 0 && !isCreating ? (
        <EmptyCard title="No custom fields yet" />
      ) : (
        <SettingGroup>
          {customFields.map((field, index) => {
            const typeConfig = getFieldTypeConfig(field.type);
            const TypeIcon = typeConfig.icon;

            if (editingId === field.id) {
              return (
                <div key={field.id} className="space-y-4 p-4 md:px-5">
                  <div className="flex items-center gap-3">
                    <Input
                      ref={editNameRef}
                      value={editName}
                      onChange={(e) => setEditName(e.target.value)}
                      aria-label="Field name"
                      placeholder="Field name"
                      className="flex-1"
                      onKeyDown={(e) => {
                        if (e.key === "Enter") saveEdit();
                        if (e.key === "Escape") cancelEdit();
                      }}
                    />
                    <div className="flex shrink-0 items-center gap-2">
                      <span className="text-sm text-muted-foreground">Required</span>
                      <ToggleSwitch
                        enabled={editRequired}
                        onChange={setEditRequired}
                        ariaLabel="Required"
                        size="sm"
                      />
                    </div>
                  </div>

                  {(field.type === "single_select" || field.type === "multi_select") && (
                    <OptionsEditor
                      options={editOptions}
                      onChange={setEditOptions}
                      onAdd={addEditOption}
                    />
                  )}

                  <div className="flex justify-end gap-2">
                    <Button size="md" variant="ghost" onClick={cancelEdit}>
                      Cancel
                    </Button>
                    <Button size="md" onClick={saveEdit} disabled={!editName.trim()}>
                      Save
                    </Button>
                  </div>
                </div>
              );
            }

            return (
              <div
                key={field.id}
                draggable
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
                <DotsSixVertical
                  size={16}
                  className="shrink-0 cursor-grab text-subtle-foreground"
                />
                <TypeIcon size={16} className="shrink-0 text-muted-foreground" />
                <div className="flex min-w-0 flex-1 items-center gap-2">
                  <span className="truncate text-sm font-medium text-foreground">{field.name}</span>
                  {field.isRequired && <StatusPill tone="info">Required</StatusPill>}
                </div>
                <span className="hidden shrink-0 text-sm text-muted-foreground sm:inline">
                  {typeConfig.label}
                </span>
                <RowActions
                  name={field.name}
                  onEdit={() => startEdit(field)}
                  onDelete={() => setDeleteTarget(field)}
                />
              </div>
            );
          })}

          {isCreating && (
            <div className="space-y-4 p-4 md:px-5">
              <Input
                ref={newNameRef}
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                aria-label="Field name"
                placeholder="Field name"
                onKeyDown={(e) => {
                  if (e.key === "Escape") resetCreateForm();
                }}
              />

              <div>
                <p className="mb-1 text-sm text-muted-foreground">Type</p>
                <div className="grid grid-cols-4 gap-2 lg:grid-cols-7">
                  {FIELD_TYPES.map(({ type, label, icon: Icon }) => (
                    <button
                      key={type}
                      type="button"
                      aria-pressed={newType === type}
                      onClick={() => {
                        setNewType(type);
                        if (type !== "single_select" && type !== "multi_select") {
                          setNewOptions([]);
                        }
                      }}
                      className={cn(
                        "focus-ring flex flex-col items-center gap-1 rounded-md p-2 text-xs transition-shadow duration-150",
                        newType === type
                          ? "bg-primary/5 text-primary shadow-edge-primary"
                          : "text-muted-foreground shadow-edge hover:text-foreground hover:shadow-edge-strong",
                      )}
                    >
                      <Icon size={16} />
                      <span>{label}</span>
                    </button>
                  ))}
                </div>
              </div>

              {(newType === "single_select" || newType === "multi_select") && (
                <OptionsEditor options={newOptions} onChange={setNewOptions} onAdd={addNewOption} />
              )}

              <div className="flex items-center gap-2">
                <ToggleSwitch
                  enabled={newRequired}
                  onChange={setNewRequired}
                  ariaLabel="Required"
                  size="sm"
                />
                <span className="text-sm text-muted-foreground">Required</span>
              </div>

              <div className="flex justify-end gap-2">
                <Button size="md" variant="ghost" onClick={resetCreateForm}>
                  Cancel
                </Button>
                <Button
                  size="md"
                  onClick={handleCreate}
                  disabled={!newName.trim()}
                  loading={isSubmitting}
                >
                  Create field
                </Button>
              </div>
            </div>
          )}
        </SettingGroup>
      )}

      <PageSection title="System fields">
        <SettingGroup>
          {systemFields.map((field) => {
            const typeConfig = getFieldTypeConfig(field.type);
            const TypeIcon = typeConfig.icon;
            return (
              <div key={field.id} className="flex items-center gap-3 px-4 py-3 md:px-5">
                <TypeIcon size={16} className="shrink-0 text-muted-foreground" />
                <span className="min-w-0 flex-1 truncate text-sm text-foreground">
                  {field.name}
                </span>
                <span className="shrink-0 text-sm text-muted-foreground">{typeConfig.label}</span>
              </div>
            );
          })}
        </SettingGroup>
      </PageSection>

      <ConfirmDialog
        isOpen={!!deleteTarget}
        onClose={() => setDeleteTarget(null)}
        onConfirm={handleDeleteConfirm}
        title="Delete field"
        message={`"${deleteTarget?.name}" and its values are removed from all tasks. This cannot be undone.`}
        confirmLabel="Delete field"
        variant="danger"
      />
    </PageContainer>
  );
}

interface OptionsEditorProps {
  options: SelectOption[];
  onChange: (options: SelectOption[]) => void;
  onAdd: () => void;
}

function OptionsEditor({ options, onChange, onAdd }: OptionsEditorProps) {
  const updateOption = (index: number, updates: Partial<SelectOption>) => {
    const updated = options.map((opt, i) => (i === index ? { ...opt, ...updates } : opt));
    onChange(updated);
  };

  const removeOption = (index: number) => {
    onChange(options.filter((_, i) => i !== index));
  };

  return (
    <div>
      <p className="mb-1 text-sm text-muted-foreground">Options</p>
      <div className="space-y-2">
        {options.map((opt, index) => (
          <div key={opt.id} className="flex items-center gap-2">
            <input
              type="color"
              value={opt.color}
              onChange={(e) => updateOption(index, { color: e.target.value })}
              aria-label={`Option ${index + 1} color`}
              className="w-6 h-6 shrink-0 rounded-full border border-border cursor-pointer p-0 appearance-none bg-transparent [&::-webkit-color-swatch-wrapper]:p-0 [&::-webkit-color-swatch]:rounded-full [&::-webkit-color-swatch]:border-0"
            />
            <Input
              type="text"
              value={opt.label}
              onChange={(e) => updateOption(index, { label: e.target.value })}
              aria-label={`Option ${index + 1}`}
              placeholder={`Option ${index + 1}`}
              className="flex-1 h-8 px-2"
            />
            <Button
              variant="ghost"
              size="icon"
              onClick={() => removeOption(index)}
              aria-label={`Remove option ${index + 1}`}
              className="hover:text-red-500"
            >
              <X size={16} />
            </Button>
          </div>
        ))}
      </div>
      <Button variant="ghost" size="sm" onClick={onAdd} className="mt-2">
        <Plus size={14} />
        Add option
      </Button>
    </div>
  );
}
