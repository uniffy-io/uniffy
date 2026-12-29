import type { SerializedMessage } from "@features/chat/chatSerializer";

export type AgentRunEnd = "stopped" | "interrupted";

/** How the agent run a message started ended early: a person stopped it, or the server did. */
export function agentRunEnd({ metadata }: SerializedMessage): AgentRunEnd | null {
  if (metadata.agent_run_interrupted === "true") return "interrupted";
  if (metadata.agent_run_stopped === "true") return "stopped";
  return null;
}
