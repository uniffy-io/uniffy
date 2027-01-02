import React from "react";
import { useLocalSearchParams } from "expo-router";
import { Screen } from "@shared/components/Screen";
import { ScreenHeader } from "@shared/components/ScreenHeader";
import { ProjectResources } from "@features/projects/components/ProjectResources";
import { useProject, useProjectTasks } from "@features/projects/useProjects";

export function ResourcesScreen() {
  const { projectId } = useLocalSearchParams<{ projectId: string }>();
  const project = useProject(projectId).data;
  const { tasks, complete, failed, retry } = useProjectTasks(projectId);

  return (
    <Screen header={<ScreenHeader title="Resources" subtitle={project?.name} />}>
      <ProjectResources tasks={tasks} complete={complete} failed={failed} onRetry={retry} />
    </Screen>
  );
}
