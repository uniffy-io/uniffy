import { useCallback } from "react";
import { useAppSelector } from "@/app/hooks";
import type { TaskHit } from "@/features/projects/hooks/useTaskSearch";
import { createSealedRecents } from "@/shared/crypto/sealedRecents";
import { useSealedRecents } from "@/shared/hooks/useSealedRecents";

/** Tasks each person last picked in the Log time dialog, newest first. */
const taskPicks = createSealedRecents<TaskHit>({
  name: "time-task-picks",
  limit: 8,
  idOf: (task) => task.id,
});

export function useRecentTaskPicks(): {
  recent: readonly TaskHit[];
  remember: (task: TaskHit) => void;
} {
  const organizationId = useAppSelector((state) => state.auth.currentOrganizationId);
  const userId = useAppSelector((state) => state.auth.user?.id);
  const recent = useSealedRecents(taskPicks, organizationId, userId);

  const remember = useCallback(
    (task: TaskHit) => {
      if (organizationId && userId) void taskPicks.record({ organizationId, userId }, task);
    },
    [organizationId, userId],
  );

  return { recent, remember };
}
