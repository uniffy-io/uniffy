import { useState, useCallback, useMemo } from "react";
import { Folder, LockSimple, Buildings } from "@phosphor-icons/react";
import { useAppDispatch } from "@/app/hooks";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Modal, ModalBody, ModalFooter, ModalHeader } from "@/components/ui/modal";
import { cn } from "@/shared/utils/cn";
import { AccessMode } from "@uniffy/proto/common/v1/common_pb";
import { moveNote, updateNote } from "@/features/notes/store/notesSlice";
import { NoteFolderPicker } from "@/features/notes/components/sidebar/NoteFolderPicker";
import type { MoveTarget } from "@/features/notes/components/sidebar/types";

type VisibilityOption = "personal" | "organization";

interface NoteMoveDialogProps {
  target: MoveTarget;
  onClose: () => void;
}

export function NoteMoveDialog({ target, onClose }: NoteMoveDialogProps) {
  const dispatch = useAppDispatch();

  const [selectedVisibility, setSelectedVisibility] = useState<VisibilityOption>(
    target.currentAccessMode === AccessMode.OPEN_TO_ORG ? "organization" : "personal",
  );
  const [selectedFolderId, setSelectedFolderId] = useState<string | null>(target.currentParentId);
  const [isMoving, setIsMoving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showOrgConfirm, setShowOrgConfirm] = useState(false);

  const handleSelectFolder = useCallback(
    (folderId: string | null) => {
      if (folderId === target.noteId) return;
      setSelectedFolderId(folderId);
    },
    [target.noteId],
  );

  const handleVisibilityChange = useCallback((visibility: VisibilityOption) => {
    setSelectedVisibility(visibility);
    setSelectedFolderId(null);
  }, []);

  const canMove = useMemo(() => {
    const newAccessMode =
      selectedVisibility === "organization" ? AccessMode.OPEN_TO_ORG : AccessMode.OWNER_ONLY;

    const accessModeChanged = newAccessMode !== target.currentAccessMode;
    const folderChanged = selectedFolderId !== target.currentParentId;

    return accessModeChanged || folderChanged;
  }, [selectedVisibility, selectedFolderId, target.currentAccessMode, target.currentParentId]);

  const performMove = useCallback(async () => {
    setIsMoving(true);
    setError(null);

    try {
      const targetAccessMode =
        selectedVisibility === "organization" ? AccessMode.OPEN_TO_ORG : AccessMode.OWNER_ONLY;

      // Change access mode if needed
      if (targetAccessMode !== target.currentAccessMode) {
        await dispatch(
          moveNote({
            noteId: target.noteId,
            targetAccessMode,
          }),
        ).unwrap();
      }

      // Change parent folder if needed
      const newParentId = selectedFolderId ?? "";
      const currentParentId = target.currentParentId ?? "";
      if (newParentId !== currentParentId) {
        await dispatch(
          updateNote({
            noteId: target.noteId,
            parentId: newParentId,
          }),
        ).unwrap();
      }

      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to move note");
    } finally {
      setIsMoving(false);
      setShowOrgConfirm(false);
    }
  }, [dispatch, selectedVisibility, selectedFolderId, target, onClose]);

  const handleMove = useCallback(async () => {
    const targetAccessMode =
      selectedVisibility === "organization" ? AccessMode.OPEN_TO_ORG : AccessMode.OWNER_ONLY;

    if (
      targetAccessMode === AccessMode.OPEN_TO_ORG &&
      target.currentAccessMode !== AccessMode.OPEN_TO_ORG
    ) {
      setShowOrgConfirm(true);
      return;
    }

    await performMove();
  }, [selectedVisibility, target.currentAccessMode, performMove]);

  return (
    <Modal onClose={onClose} closeDisabled={isMoving} maxWidth="max-w-md">
      <ModalHeader title={`Move ${target.noteTitle}`} />

      <ModalBody>
        <div>
          <label className="block text-sm text-muted-foreground mb-1">Move to</label>
          <div className="flex gap-2">
            <button
              onClick={() => handleVisibilityChange("personal")}
              className={cn(
                "flex-1 flex items-center justify-center gap-2 px-4 py-3 rounded-lg border-2 transition-all",
                selectedVisibility === "personal"
                  ? "border-primary bg-primary/5"
                  : "border-border hover:border-border-strong",
              )}
            >
              <LockSimple
                size={20}
                weight={selectedVisibility === "personal" ? "fill" : "duotone"}
                className={
                  selectedVisibility === "personal" ? "text-primary" : "text-muted-foreground"
                }
              />
              <span
                className={cn(
                  "font-medium",
                  selectedVisibility === "personal" ? "text-primary" : "text-muted-foreground",
                )}
              >
                Personal
              </span>
            </button>
            <button
              onClick={() => handleVisibilityChange("organization")}
              className={cn(
                "flex-1 flex items-center justify-center gap-2 px-4 py-3 rounded-lg border-2 transition-all",
                selectedVisibility === "organization"
                  ? "border-primary bg-primary/5"
                  : "border-border hover:border-border-strong",
              )}
            >
              <Buildings
                size={20}
                weight={selectedVisibility === "organization" ? "fill" : "duotone"}
                className={
                  selectedVisibility === "organization" ? "text-primary" : "text-muted-foreground"
                }
              />
              <span
                className={cn(
                  "font-medium",
                  selectedVisibility === "organization" ? "text-primary" : "text-muted-foreground",
                )}
              >
                Organization
              </span>
            </button>
          </div>
        </div>

        <div>
          <label className="block text-sm text-muted-foreground mb-1">Folder</label>
          <div className="border border-border rounded-lg max-h-64 overflow-y-auto">
            <div
              className={cn(
                "flex items-center gap-2 px-3 py-2 cursor-pointer transition-colors border-b border-border",
                selectedFolderId === null && "bg-primary/10",
              )}
              onClick={() => handleSelectFolder(null)}
            >
              <Folder size={16} weight="duotone" className="text-muted-foreground" />
              <span className="text-sm font-medium">Root (No folder)</span>
            </div>

            <NoteFolderPicker
              key={selectedVisibility}
              section={selectedVisibility}
              excludeId={target.noteId}
              selectedId={selectedFolderId}
              onSelect={handleSelectFolder}
            />
          </div>
        </div>

        {error && (
          <div className="p-3 rounded-md bg-destructive/10 border border-destructive/30">
            <p className="text-sm text-destructive">{error}</p>
          </div>
        )}
      </ModalBody>

      <ModalFooter>
        <Button variant="ghost" onClick={onClose} disabled={isMoving}>
          Cancel
        </Button>
        <Button onClick={handleMove} loading={isMoving} disabled={isMoving || !canMove}>
          {isMoving ? "Moving..." : "Move"}
        </Button>
      </ModalFooter>

      <ConfirmDialog
        isOpen={showOrgConfirm}
        onClose={() => setShowOrgConfirm(false)}
        onConfirm={performMove}
        title="Move to Organization"
        message="Moving this note to Organization will make it visible to all organization members. Any content referenced within (attached files, mentioned notes, inline media) will also become visible to the organization."
        confirmLabel="Move to Organization"
        cancelLabel="Cancel"
        variant="warning"
        loading={isMoving}
      />
    </Modal>
  );
}
