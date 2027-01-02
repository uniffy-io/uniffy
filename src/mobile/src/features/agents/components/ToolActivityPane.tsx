import React, { useMemo, useState } from "react";
import { ActivityIndicator, StyleSheet, View } from "react-native";
import { CheckCircle, StopCircle, XCircle } from "phosphor-react-native";
import { AppText } from "@shared/components/AppText";
import { Touch } from "@shared/components/Touch";
import { useTheme } from "@shared/hooks/useTheme";
import { SPACE } from "@theme/tokens";
import { AgentPane, DetailsCaret } from "@features/agents/components/AgentDetailsBlock";
import { ToolPayloadCard } from "@features/agents/components/ToolPayloadCard";
import { readableToolPayload, type ReadablePayload } from "@features/agents/toolPayload";

export type ToolStepStatus = "running" | "completed" | "failed" | "interrupted";

export interface ToolStep {
  id: string;
  toolName: string;
  /** Catalog display name, e.g. "Create Note" (see toolActionLabel). */
  label: string;
  args?: string;
  result?: string;
  status: ToolStepStatus;
  durationSecs?: number;
  /** Extra line under a running step, e.g. a slow-operation notice. */
  hint?: string;
}

function formatStepDuration(seconds: number): string {
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  const rest = seconds % 60;
  return rest > 0 ? `${minutes}m ${rest}s` : `${minutes}m`;
}

/**
 * One run of tool calls, folded to a line that names what the agent is doing. It unfolds into the
 * steps, each of which opens onto its input and result.
 *
 * Expanded while the run is live and collapsed once the answer starts, unless
 * the reader says otherwise.
 */
export function ToolActivityPane({
  steps,
  live,
  answerStarted,
}: {
  steps: readonly ToolStep[];
  live: boolean;
  answerStarted: boolean;
}) {
  const [userToggle, setUserToggle] = useState<boolean | null>(null);

  if (steps.length === 0) return null;

  const expanded = userToggle ?? !answerStarted;
  const active = steps.find((step) => step.status === "running");
  const failed = steps.filter((step) => step.status === "failed").length;
  const status = live
    ? "running"
    : failed > 0
      ? "failed"
      : steps.some((step) => step.status === "interrupted")
        ? "interrupted"
        : "completed";
  const title = live
    ? (active?.label ?? "Working")
    : steps.length === 1
      ? steps[0].label
      : `${steps.length} actions`;
  const totalSecs = steps.reduce((sum, step) => sum + (step.durationSecs ?? 0), 0);
  const note = live
    ? undefined
    : failed > 0
      ? steps.length === 1
        ? "Failed"
        : `${failed} failed`
      : totalSecs > 0
        ? formatStepDuration(totalSecs)
        : undefined;

  // No scroll compensation here: the list anchors visible content itself, so
  // the pane simply grows and the rows above it stay where they are.
  return (
    <AgentPane
      leading={<StatusIcon status={status} />}
      title={title}
      note={note}
      open={expanded}
      onToggle={() => setUserToggle(!expanded)}
    >
      {expanded ? (
        // A lone action is fully described by the title, so opening it goes
        // straight to the payloads instead of through a one-row timeline that
        // would only repeat the title and the timing.
        steps.length === 1 ? (
          <LoneStep step={steps[0]} />
        ) : (
          <View>
            {steps.map((step, idx) => (
              <StepRow key={step.id} step={step} last={idx === steps.length - 1} />
            ))}
          </View>
        )
      ) : null}
    </AgentPane>
  );
}

function StatusIcon({ status }: { status: ToolStepStatus }) {
  const T = useTheme();
  switch (status) {
    case "running":
      return <ActivityIndicator size={16} color={T.textDim} />;
    case "failed":
      return <XCircle size={18} color={T.red} weight="fill" />;
    case "interrupted":
      return <StopCircle size={18} color={T.textDim} weight="fill" />;
    default:
      // Only a failure gets a color.
      return <CheckCircle size={18} color={T.textDim} weight="fill" />;
  }
}

/**
 * Reading a payload means parsing it, and a tool result can be hundreds of
 * kilobytes. The step's fields are strings, so this survives the re-render every
 * arriving message triggers on a live run.
 */
function useStepPayloads(step: ToolStep): { args: ReadablePayload; result: ReadablePayload } {
  const args = useMemo(() => readableToolPayload(step.args), [step.args]);
  const result = useMemo(() => readableToolPayload(step.result), [step.result]);
  return { args, result };
}

/** What one step was asked for, and what came back. */
function StepPayloads({ args, result }: { args: ReadablePayload; result: ReadablePayload }) {
  return (
    <>
      <ToolPayloadCard title="Input" payload={args} />
      <ToolPayloadCard title="Result" payload={result} />
    </>
  );
}

function LoneStep({ step }: { step: ToolStep }) {
  const { args, result } = useStepPayloads(step);
  return (
    <>
      <StepHint step={step} />
      <StepPayloads args={args} result={result} />
    </>
  );
}

function StepHint({ step }: { step: ToolStep }) {
  if (step.status !== "running" || !step.hint) return null;
  return (
    <AppText variant="footnote" tone="secondary">
      {step.hint}
    </AppText>
  );
}

function StepRow({ step, last }: { step: ToolStep; last: boolean }) {
  const T = useTheme();
  const [showDetails, setShowDetails] = useState(false);

  const { args, result } = useStepPayloads(step);
  const hasDetails = args.kind !== "empty" || result.kind !== "empty";
  const outcome =
    step.status === "interrupted"
      ? "Interrupted"
      : step.status === "failed"
        ? "Failed"
        : step.durationSecs
          ? formatStepDuration(step.durationSecs)
          : null;

  return (
    <View style={styles.step}>
      <View style={styles.rail}>
        <StatusIcon status={step.status} />
        {last ? null : <View style={[styles.railLine, { backgroundColor: T.border }]} />}
      </View>
      <View style={[styles.stepBody, last && styles.stepLast]}>
        <Touch
          style={styles.stepHead}
          onPress={() => setShowDetails(!showDetails)}
          disabled={!hasDetails}
          hitSlop={SPACE.sm}
          accessibilityState={{ expanded: showDetails }}
        >
          <AppText variant="callout" numberOfLines={2} style={styles.stepLabel}>
            {step.label}
          </AppText>
          {outcome ? (
            <AppText variant="footnote" tone={step.status === "failed" ? "danger" : "secondary"}>
              {outcome}
            </AppText>
          ) : null}
          {hasDetails ? <DetailsCaret open={showDetails} /> : null}
        </Touch>
        <StepHint step={step} />
        {showDetails ? <StepPayloads args={args} result={result} /> : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  step: { flexDirection: "row", gap: SPACE.sm },
  rail: { width: 18, alignItems: "center", paddingTop: 2 },
  railLine: { width: 1, flex: 1, marginTop: SPACE.xs, marginBottom: SPACE.xxs },
  stepBody: { flex: 1, minWidth: 0, gap: SPACE.sm, paddingBottom: SPACE.lg },
  stepLast: { paddingBottom: 0 },
  stepHead: { flexDirection: "row", alignItems: "center", gap: SPACE.sm },
  stepLabel: { flex: 1 },
});
