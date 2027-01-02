import React from "react";
import { StyleSheet } from "react-native";
import { Pause, Play, Stop, Timer } from "phosphor-react-native";
import { IconButton } from "@shared/components/IconButton";
import { HEADER_ICONS } from "@shared/components/headerIcons";
import { ListGroup } from "@shared/components/ListGroup";
import { ListRow } from "@shared/components/ListRow";
import type { HeaderAction } from "@shared/components/screenHeaderTypes";
import { confirmDestructive } from "@shared/lib/confirmDestructive";
import { SPACE } from "@theme/tokens";
import { formatClock } from "@features/projects/timeSerializer";
import type { SerializedTimer } from "@features/projects/timeSerializer";
import { useActiveTimer, useTimerElapsed } from "@features/projects/useActiveTimer";
import {
  usePauseTimer,
  useResumeTimer,
  useStartTimer,
  useStopTimer,
} from "@features/projects/useTimeMutations";

/**
 * The person's timer on one task: the header action that starts it, and the clock with its buttons
 * while it runs here.
 */
export function useTimerAction(
  taskId: string,
  projectId: string | undefined,
): { action: HeaderAction; clock: React.ReactNode } {
  const timer = useActiveTimer().data ?? null;
  const here = timer?.taskId === taskId ? timer : null;
  const running = Boolean(here?.startedAt);
  const start = useStartTimer();
  const pause = usePauseTimer();
  const resume = useResumeTimer();
  const stop = useStopTimer();
  const busy = start.isPending || pause.isPending || resume.isPending || stop.isPending;

  const startHere = () => {
    if (projectId) start.mutate({ taskId, projectId });
  };
  const startOrSwitch = () => {
    if (!timer) {
      startHere();
      return;
    }
    const label = `${timer.projectSlug.toUpperCase()}-${timer.taskNumber}`;
    confirmDestructive({
      title: "Switch timer",
      message: `Stop the timer on ${label}, log its time on today, and start one here?`,
      confirmLabel: "Switch",
      onConfirm: startHere,
    });
  };
  const toggle = () => (running ? pause.mutate() : resume.mutate());
  const stopHere = () => {
    if (projectId) stop.mutate({ taskId, projectId });
  };

  const shared = {
    key: "timer",
    icon: HEADER_ICONS.timer,
    disabled: busy || !projectId,
  };
  return {
    action: here
      ? {
          ...shared,
          label: "Timer",
          active: true,
          menu: [
            {
              items: [
                {
                  key: "timer-toggle",
                  label: running ? "Pause timer" : "Resume timer",
                  onPress: toggle,
                },
                { key: "timer-stop", label: "Stop and log the time", onPress: stopHere },
              ],
            },
          ],
        }
      : { ...shared, label: "Start timer", onPress: startOrSwitch },
    clock: here ? (
      <RunningClock timer={here} busy={busy} onToggle={toggle} onStop={stopHere} />
    ) : null,
  };
}

function RunningClock({
  timer,
  busy,
  onToggle,
  onStop,
}: {
  timer: SerializedTimer;
  busy: boolean;
  onToggle: () => void;
  onStop: () => void;
}) {
  const elapsed = useTimerElapsed(timer);
  const running = Boolean(timer.startedAt);
  return (
    <ListGroup testID="timer-controls">
      <ListRow
        icon={Timer}
        title={formatClock(elapsed)}
        subtitle={running ? "Timer runs" : "Timer is paused"}
        trailing={
          <>
            <IconButton
              icon={running ? Pause : Play}
              label={running ? "Pause timer" : "Resume timer"}
              onPress={onToggle}
              disabled={busy}
              testID="timer-toggle"
              style={styles.button}
            />
            <IconButton
              icon={Stop}
              tone="danger"
              label="Stop timer and log the time"
              onPress={onStop}
              disabled={busy}
              testID="timer-stop"
              style={styles.lastButton}
            />
          </>
        }
      />
    </ListGroup>
  );
}

const styles = StyleSheet.create({
  button: { marginVertical: -SPACE.sm },
  lastButton: { marginVertical: -SPACE.sm, marginLeft: -SPACE.sm, marginRight: -SPACE.md },
});
