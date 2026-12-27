import React, { useState } from "react";
import {
  useKeyboardBindings,
  formatShortcut,
} from "@/features/settings/hooks/useKeyboardShortcuts";
import { useSettings } from "@/features/settings/hooks/useSettings";
import { PageHeader, PageContainer, PageSection } from "@/components/ui/page";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";

const SHORTCUT_CATEGORIES = [
  {
    id: "navigation",
    label: "Navigation",
    shortcuts: [{ action: "nav.search", label: "Search" }],
  },
  {
    id: "app",
    label: "Application",
    shortcuts: [
      { action: "app.settings", label: "Open settings" },
      { action: "app.commandPalette", label: "Command palette" },
      { action: "app.help", label: "Help" },
      { action: "app.zenMode", label: "Zen mode" },
      { action: "app.toggleSidebar", label: "Toggle sidebar" },
      { action: "app.showUploads", label: "Show uploads" },
    ],
  },
  {
    id: "comments",
    label: "Comments",
    shortcuts: [
      { action: "comments.toggle", label: "Toggle comments panel" },
      { action: "comments.new", label: "New comment" },
    ],
  },
  {
    id: "chat",
    label: "Chat",
    shortcuts: [{ action: "chat.editLast", label: "Edit last message" }],
  },
  {
    id: "calls",
    label: "Calls",
    shortcuts: [
      { action: "calls.mute", label: "Mute / unmute microphone" },
      { action: "calls.camera", label: "Toggle camera" },
      { action: "calls.answer", label: "Answer call (open setup)" },
      { action: "calls.decline", label: "Decline call" },
      { action: "calls.leave", label: "Leave call" },
      { action: "calls.pushToTalk", label: "Hold to talk while muted" },
    ],
  },
  {
    id: "recording",
    label: "Screen recording",
    shortcuts: [{ action: "recording.toggleQuickClip", label: "Start / stop quick recording" }],
  },
  {
    id: "time",
    label: "Time tracking",
    shortcuts: [{ action: "time.toggleTimer", label: "Start / pause / resume timer" }],
  },
  {
    id: "editor",
    label: "Notes editor",
    shortcuts: [
      { action: "editor.undo", label: "Undo" },
      { action: "editor.redo", label: "Redo" },
    ],
  },
  {
    id: "viewer",
    label: "File viewer",
    shortcuts: [
      { action: "viewer.close", label: "Close viewer" },
      { action: "viewer.next", label: "Next file" },
      { action: "viewer.previous", label: "Previous file" },
      { action: "viewer.togglePlay", label: "Play/pause" },
      { action: "viewer.fullscreen", label: "Toggle fullscreen" },
      { action: "viewer.zoomIn", label: "Zoom in" },
      { action: "viewer.zoomOut", label: "Zoom out" },
      { action: "viewer.zoomReset", label: "Reset zoom" },
      { action: "viewer.rotateRight", label: "Rotate right" },
      { action: "viewer.download", label: "Download file" },
      { action: "viewer.edit", label: "Edit image" },
      { action: "viewer.toggleSidebar", label: "Toggle sidebar" },
      { action: "viewer.search", label: "Search in document" },
      { action: "viewer.print", label: "Print" },
    ],
  },
  {
    id: "imageEditor",
    label: "Image editor",
    shortcuts: [
      { action: "imageEditor.undo", label: "Undo" },
      { action: "imageEditor.redo", label: "Redo" },
      { action: "imageEditor.save", label: "Save" },
      { action: "imageEditor.cancel", label: "Cancel / exit" },
      { action: "imageEditor.rotateRight", label: "Rotate right" },
      { action: "imageEditor.rotateLeft", label: "Rotate left" },
      { action: "imageEditor.flipH", label: "Flip horizontal" },
      { action: "imageEditor.flipV", label: "Flip vertical" },
      { action: "imageEditor.crop", label: "Crop tool" },
      { action: "imageEditor.applyCrop", label: "Apply crop" },
    ],
  },
  {
    id: "canvas",
    label: "Canvas",
    shortcuts: [
      { action: "canvas.addText", label: "Add text block" },
      { action: "canvas.addShape", label: "Add shape" },
      { action: "canvas.deleteSelected", label: "Delete selected" },
      { action: "canvas.selectAll", label: "Select all" },
      { action: "canvas.fitView", label: "Fit to view" },
      { action: "canvas.zoomIn", label: "Zoom in" },
      { action: "canvas.zoomOut", label: "Zoom out" },
      { action: "canvas.undo", label: "Undo" },
      { action: "canvas.redo", label: "Redo" },
    ],
  },
];

const getActionLabel = (action: string): string => {
  for (const category of SHORTCUT_CATEGORIES) {
    const shortcut = category.shortcuts.find((s) => s.action === action);
    if (shortcut) return shortcut.label;
  }
  return action;
};

// Mac Cmd and Win/Linux Ctrl are equivalent in our binding language; collapse both for conflict checks.
const normalizeBinding = (binding: string): string => {
  return binding.toLowerCase().replace(/cmd/g, "ctrl");
};

interface ConflictInfo {
  action: string;
  label: string;
}

interface ShortcutEditorProps {
  action: string;
  label: string;
  currentBinding: string;
  allBindings: Record<string, string>;
  onUpdate: (action: string, binding: string, conflictingAction?: string) => void;
  onReset: (action: string) => void;
}

function ShortcutEditor({
  action,
  label,
  currentBinding,
  allBindings,
  onUpdate,
  onReset,
}: ShortcutEditorProps) {
  const [isEditing, setIsEditing] = useState(false);
  const [tempBinding, setTempBinding] = useState("");
  const [conflict, setConflict] = useState<ConflictInfo | null>(null);

  const checkConflict = (binding: string): ConflictInfo | null => {
    const normalizedNew = normalizeBinding(binding);

    for (const [otherAction, otherBinding] of Object.entries(allBindings)) {
      if (otherAction === action) continue;
      if (!otherBinding) continue;

      if (normalizeBinding(otherBinding) === normalizedNew) {
        return {
          action: otherAction,
          label: getActionLabel(otherAction),
        };
      }
    }
    return null;
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    e.preventDefault();

    const parts: string[] = [];
    if (e.ctrlKey || e.metaKey) parts.push("Ctrl");
    if (e.shiftKey) parts.push("Shift");
    if (e.altKey) parts.push("Alt");

    let key = e.key;
    if (key === " ") key = "Space";
    else if (key.length === 1) key = key.toUpperCase();
    else if (key.startsWith("Arrow")) key = key.replace("Arrow", "");

    if (["Control", "Shift", "Alt", "Meta"].includes(key)) return;

    parts.push(key);
    const binding = parts.join("+");
    setTempBinding(binding);
    setConflict(checkConflict(binding));
  };

  const handleSave = () => {
    if (tempBinding) {
      onUpdate(action, tempBinding, conflict?.action);
    }
    setIsEditing(false);
    setTempBinding("");
    setConflict(null);
  };

  const handleCancel = () => {
    setIsEditing(false);
    setTempBinding("");
    setConflict(null);
  };

  if (isEditing) {
    return (
      <div
        className={`py-3 px-4 rounded-lg ${conflict ? "border status-warning" : "bg-primary/5 shadow-edge-primary"}`}
      >
        <div className="flex items-center justify-between">
          <span className="text-sm font-medium text-foreground">{label}</span>
          <div className="flex items-center gap-2">
            <Input
              type="text"
              className="h-auto w-32 rounded px-2 py-1 text-center font-mono"
              style={conflict ? { borderColor: "var(--status-warning)" } : undefined}
              value={tempBinding || "Press keys..."}
              readOnly
              onKeyDown={handleKeyDown}
              autoFocus
            />
            <Button
              size="xs"
              onClick={handleSave}
              disabled={!tempBinding}
              style={conflict ? { backgroundColor: "var(--status-warning)" } : undefined}
            >
              {conflict ? "Overwrite" : "Save"}
            </Button>
            <Button variant="secondary" size="xs" onClick={handleCancel}>
              Cancel
            </Button>
          </div>
        </div>
        {conflict && (
          <div className="mt-2 text-sm" style={{ color: "var(--status-warning)" }}>
            This shortcut is already used by "{conflict.label}". Saving will remove it from that
            action.
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="flex items-center justify-between py-2.5 md:py-3 px-3 md:px-4 rounded-lg hover:bg-muted/50 transition-colors group">
      <span className="text-sm font-medium text-foreground">{label}</span>
      <div className="flex items-center gap-2 shrink-0">
        <button
          type="button"
          className="px-2 md:px-3 py-1 text-xs md:text-sm font-mono bg-muted rounded text-foreground hover:bg-muted/80 transition-colors"
          onClick={() => setIsEditing(true)}
        >
          {formatShortcut(currentBinding)}
        </button>
        <Button
          variant="ghost"
          size="xs"
          className="opacity-0 group-hover:opacity-100 transition-opacity"
          onClick={() => onReset(action)}
        >
          Reset
        </Button>
      </div>
    </div>
  );
}

export function KeyboardShortcutsSection() {
  const bindings = useKeyboardBindings();
  const { updateSettings } = useSettings();

  const handleUpdate = (action: string, binding: string, conflictingAction?: string) => {
    // Sparse update: undefined entries clear the override and fall back to DEFAULT_SHORTCUTS.
    const bindingsUpdate: Record<string, string | undefined> = { [action]: binding };
    if (conflictingAction) {
      bindingsUpdate[conflictingAction] = undefined;
    }

    updateSettings({
      keyboardShortcuts: {
        bindings: bindingsUpdate as Record<string, string>,
      },
    });
  };

  const handleReset = (action: string) => {
    updateSettings({
      keyboardShortcuts: {
        bindings: { [action]: undefined as unknown as string },
      },
    });
  };

  return (
    <PageContainer>
      <PageHeader title="Keyboard shortcuts" />

      {SHORTCUT_CATEGORIES.map(({ id, label, shortcuts }) => (
        <PageSection key={id} title={label}>
          <Card tone="surface" className="space-y-1">
            {shortcuts.map(({ action, label: shortcutLabel }) => (
              <ShortcutEditor
                key={action}
                action={action}
                label={shortcutLabel}
                currentBinding={bindings[action] || ""}
                allBindings={bindings}
                onUpdate={handleUpdate}
                onReset={handleReset}
              />
            ))}
          </Card>
        </PageSection>
      ))}
    </PageContainer>
  );
}
