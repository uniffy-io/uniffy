import React, { useMemo, useState } from "react";
import { StyleSheet, View } from "react-native";
import {
  ArrowClockwise,
  CheckCircle,
  FileText,
  Lightning,
  Warning,
  XCircle,
} from "phosphor-react-native";
import { AppText } from "@shared/components/AppText";
import { MarkdownRenderer } from "@shared/components/MarkdownRenderer";
import { useTheme } from "@shared/hooks/useTheme";
import { SPACE } from "@theme/tokens";
import type { SerializedMessage } from "@features/chat/chatSerializer";
import { parseImageMeta } from "@features/agents/imageMeta";
import { internalToolName, toolActionLabel, useToolLabels } from "@features/agents/toolLabels";
import { GeneratedImageCard } from "@features/agents/components/GeneratedImageCard";
import { AgentPane, MonoBlock } from "@features/agents/components/AgentDetailsBlock";
import { ToolActivityPane, type ToolStep } from "@features/agents/components/ToolActivityPane";

const ERROR_RESULT_RE = /^(Error|Permission denied|Not found|Validation error)/i;

// A longer text is not a title any more.
const ERROR_TITLE_MAX_CHARS = 90;

const IMAGE_TOOL_HINT = "Image generation can take up to 5 minutes.";

function meta(message: SerializedMessage, key: string): string | undefined {
  const value = message.metadata?.[key];
  return value && value.length > 0 ? value : undefined;
}

/** Agent message kinds that render a special body instead of markdown. */
export function isSpecialAgentKind(message: SerializedMessage): boolean {
  const kind = message.metadata?.kind;
  return !!kind && kind !== "final";
}

export function AgentMessageBody({
  message,
  agentActive,
  toolRun,
  toolResultFor,
  resolveUserName,
}: {
  message: SerializedMessage;
  agentActive: boolean;
  /** A folded run of consecutive tool calls, oldest first; absent for a lone call. */
  toolRun?: SerializedMessage[];
  toolResultFor: (toolCallId: string) => SerializedMessage | undefined;
  resolveUserName?: (userId: string) => string | undefined;
}) {
  // Every label below resolves through the catalog cache, which fills after a
  // cached transcript has already rendered.
  useToolLabels();

  const kind = message.metadata?.kind ?? "final";
  switch (kind) {
    case "tool_call":
      return (
        <AgentToolActivityPane
          toolMessages={toolRun && toolRun.length > 0 ? toolRun : [message]}
          agentActive={agentActive}
          toolResultFor={toolResultFor}
        />
      );
    case "tool_result":
      // A result whose call row is present is absorbed into the run pane (the
      // list drops it); this only renders an orphan.
      return <ToolResultRow message={message} />;
    case "summary":
      return <SummaryRow message={message} />;
    case "context_reset":
      return <ContextResetRow message={message} resolveUserName={resolveUserName} />;
    case "agent_error":
      return <AgentErrorRow message={message} />;
    case "confirmation_resolved":
      return <ConfirmationResolvedRow message={message} />;
    case "confirmation_request":
      // Live approval cards render above the composer from the pending
      // approvals query; the persisted message row stays silent.
      return null;
    case "skill_draft":
      return <SkillDraftRow message={message} />;
    default:
      return null;
  }
}

/**
 * Binds a run of tool-call rows to the activity pane: each call pairs with its
 * result row for status, timing and payload, and a generated image hangs its
 * card off the run.
 */
function AgentToolActivityPane({
  toolMessages,
  agentActive,
  toolResultFor,
}: {
  toolMessages: SerializedMessage[];
  agentActive: boolean;
  toolResultFor: (toolCallId: string) => SerializedMessage | undefined;
}) {
  const steps = useMemo<ToolStep[]>(
    () =>
      toolMessages.map((message) => {
        const toolName = meta(message, "tool_name") ?? "tool";
        const toolCallId = meta(message, "tool_call_id");
        const resultMsg = toolCallId ? toolResultFor(toolCallId) : undefined;
        const result = resultMsg?.content || (resultMsg && meta(resultMsg, "tool_result")) || "";
        const failed = !!resultMsg && ERROR_RESULT_RE.test(result);
        const running = !resultMsg && agentActive;
        const interrupted = !resultMsg && !agentActive;
        const isImage = internalToolName(toolName).includes("image");
        return {
          id: message.id,
          toolName,
          label: toolActionLabel(toolName),
          args: meta(message, "tool_args"),
          result: result || undefined,
          status: running
            ? "running"
            : interrupted
              ? "interrupted"
              : failed
                ? "failed"
                : "completed",
          durationSecs: resultMsg
            ? Math.max(0, Math.round(resultMsg.createdAtSeconds - message.createdAtSeconds))
            : undefined,
          hint: running && isImage ? IMAGE_TOOL_HINT : undefined,
        };
      }),
    [toolMessages, agentActive, toolResultFor],
  );

  // A generated image carries its resolved params on the result row; they are
  // what the regenerate menu patches, and the model never saw most of them.
  // Parsing that metadata is JSON work on the render path of a screen that
  // re-renders on every stream event.
  const imageResults = useMemo(
    () =>
      toolMessages.flatMap((message) => {
        const toolCallId = meta(message, "tool_call_id");
        const resultMsg = toolCallId ? toolResultFor(toolCallId) : undefined;
        const imageMeta = resultMsg ? parseImageMeta(resultMsg.metadata?.tool_meta) : null;
        return imageMeta && resultMsg ? [{ messageId: resultMsg.id, meta: imageMeta }] : [];
      }),
    [toolMessages, toolResultFor],
  );

  const live = steps.some((step) => step.status === "running");

  return (
    <View style={styles.toolPane}>
      <ToolActivityPane steps={steps} live={live} answerStarted={!live} />
      {imageResults.map(({ messageId, meta: imageMeta }) => (
        <GeneratedImageCard
          key={messageId}
          meta={imageMeta}
          channelId={toolMessages[0].channelId}
          messageId={messageId}
        />
      ))}
    </View>
  );
}

/** An orphan tool result whose call row never arrived; a single settled step. */
function ToolResultRow({ message }: { message: SerializedMessage }) {
  const toolName = meta(message, "tool_name") ?? "tool";
  const result = message.content || meta(message, "tool_result") || "";
  const steps: ToolStep[] = [
    {
      id: message.id,
      toolName,
      label: toolActionLabel(toolName),
      result: result || undefined,
      status: ERROR_RESULT_RE.test(result) ? "failed" : "completed",
    },
  ];

  return (
    <View style={styles.toolPane}>
      <ToolActivityPane steps={steps} live={false} answerStarted />
    </View>
  );
}

/** The rolled-up message ids arrive as a JSON array in the string-valued map. */
function compactedCount(raw: string | undefined): number {
  const trimmed = raw?.trim();
  if (!trimmed || !trimmed.startsWith("[") || !trimmed.endsWith("]")) return 0;
  return trimmed
    .slice(1, -1)
    .split(",")
    .filter((entry) => entry.trim().length > 0).length;
}

function SummaryRow({ message }: { message: SerializedMessage }) {
  const [expanded, setExpanded] = useState(false);
  const rolledUp = compactedCount(message.metadata?.compacted_msg_ids);
  return (
    <AgentPane
      icon={FileText}
      title="Conversation summary"
      note={rolledUp > 0 ? `${rolledUp} messages` : undefined}
      open={expanded}
      onToggle={message.content ? () => setExpanded((v) => !v) : undefined}
    >
      {expanded ? <MarkdownRenderer content={message.content} density="message" /> : null}
    </AgentPane>
  );
}

/** A quiet line with an icon, for something that happened and needs no answer. */
function EventLine({ icon, children }: { icon: React.ReactNode; children: string }) {
  return (
    <View style={styles.event}>
      {icon}
      <AppText variant="footnote" tone="secondary" style={styles.eventText}>
        {children}
      </AppText>
    </View>
  );
}

function ContextResetRow({
  message,
  resolveUserName,
}: {
  message: SerializedMessage;
  resolveUserName?: (userId: string) => string | undefined;
}) {
  const T = useTheme();
  const resetByUserId = meta(message, "reset_by_user_id") ?? "";
  const name =
    meta(message, "reset_by_name") ??
    (resetByUserId ? resolveUserName?.(resetByUserId) : undefined) ??
    "someone";
  return (
    <EventLine icon={<ArrowClockwise size={16} color={T.textDim} />}>
      {`Conversation reset by ${name}`}
    </EventLine>
  );
}

function AgentErrorRow({ message }: { message: SerializedMessage }) {
  const [showRaw, setShowRaw] = useState(false);
  const display = message.content || "Unknown error";
  const raw = meta(message, "raw_error");
  const hasMore = !!raw && raw !== display;
  const long = display.length > ERROR_TITLE_MAX_CHARS;

  return (
    <AgentPane
      icon={Warning}
      iconTone="danger"
      title={long ? "The agent stopped with an error" : display}
      titleLines={4}
      open={showRaw}
      onToggle={hasMore ? () => setShowRaw(!showRaw) : undefined}
    >
      {long || showRaw ? (
        <>
          {long ? (
            <AppText variant="callout" selectable>
              {display}
            </AppText>
          ) : null}
          {showRaw && raw ? <MonoBlock text={raw} /> : null}
        </>
      ) : null}
    </AgentPane>
  );
}

function ConfirmationResolvedRow({ message }: { message: SerializedMessage }) {
  const T = useTheme();
  const decision = meta(message, "decision") ?? "approved";
  const toolName = meta(message, "tool_name") ?? "tool";
  const approved = decision === "approved";
  return (
    <EventLine
      icon={
        approved ? (
          <CheckCircle size={16} color={T.green} weight="fill" />
        ) : (
          <XCircle size={16} color={T.red} weight="fill" />
        )
      }
    >
      {`${approved ? "Allowed" : "Denied"}: ${toolActionLabel(toolName)}`}
    </EventLine>
  );
}

function SkillDraftRow({ message }: { message: SerializedMessage }) {
  const title =
    meta(message, "draft_display_name") ?? meta(message, "draft_name") ?? "Proposed skill";
  const status = meta(message, "draft_status") ?? "pending";
  return (
    <AgentPane icon={Lightning} title={`Proposed skill: ${title}`} titleLines={2}>
      <AppText variant="callout" tone="secondary">
        {status === "pending"
          ? "Review and save it in the web app."
          : status === "saved"
            ? "Saved to skills."
            : "Discarded."}
      </AppText>
    </AgentPane>
  );
}

const styles = StyleSheet.create({
  toolPane: { alignSelf: "stretch" },
  event: { flexDirection: "row", alignItems: "center", gap: SPACE.xs, paddingVertical: SPACE.xxs },
  eventText: { flexShrink: 1 },
});
