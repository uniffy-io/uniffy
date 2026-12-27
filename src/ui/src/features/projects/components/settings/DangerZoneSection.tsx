import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { useAppDispatch } from "@/app/hooks";
import { SettingGroup, SettingRow } from "@/components/ui/settings";
import { PageHeader, PageContainer } from "@/components/ui/page";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { deleteProject } from "@/features/projects/store/projectsThunks";
import type { Project } from "@/features/projects/types";

interface DangerZoneSectionProps {
  project: Project;
}

export function DangerZoneSection({ project }: DangerZoneSectionProps) {
  const dispatch = useAppDispatch();
  const navigate = useNavigate();

  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const [confirmName, setConfirmName] = useState("");
  const [isDeleting, setIsDeleting] = useState(false);

  const handleDelete = async () => {
    if (confirmName !== project.name) return;
    setIsDeleting(true);
    try {
      await dispatch(deleteProject(project.id)).unwrap();
      navigate("/projects");
    } finally {
      setIsDeleting(false);
    }
  };

  return (
    <PageContainer>
      <PageHeader title="Danger zone" />

      <SettingGroup>
        <SettingRow
          stackOnMobile
          title="Delete project"
          description="Deletes its tasks, sprints, custom fields and views for good."
          below={
            showDeleteConfirm && (
              <div className="max-w-md space-y-3">
                <p className="text-sm text-foreground">
                  Type <strong>{project.name}</strong> to confirm:
                </p>
                <Input
                  value={confirmName}
                  onChange={(e) => setConfirmName(e.target.value)}
                  placeholder={project.name}
                  autoFocus
                  onKeyDown={(e) => {
                    if (e.key === "Escape") {
                      setShowDeleteConfirm(false);
                      setConfirmName("");
                    }
                  }}
                />
                <div className="flex gap-2">
                  <Button
                    variant="ghost"
                    size="md"
                    onClick={() => {
                      setShowDeleteConfirm(false);
                      setConfirmName("");
                    }}
                    disabled={isDeleting}
                  >
                    Cancel
                  </Button>
                  <Button
                    variant="destructive"
                    size="md"
                    onClick={handleDelete}
                    disabled={confirmName !== project.name}
                    loading={isDeleting}
                  >
                    Delete project
                  </Button>
                </div>
              </div>
            )
          }
        >
          {!showDeleteConfirm && (
            <Button variant="destructive" size="md" onClick={() => setShowDeleteConfirm(true)}>
              Delete project
            </Button>
          )}
        </SettingRow>
      </SettingGroup>
    </PageContainer>
  );
}
