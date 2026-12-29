import type { ChatMessage } from "@/features/chat/types";

export type AgentRunEnd = "stopped" | "interrupted";

/** How the agent run a message started ended early: a person stopped it, or the server did. */
export function agentRunEnd({ metadata }: ChatMessage): AgentRunEnd | null {
  const marked = (value: unknown) => value === true || value === "true";
  if (marked(metadata?.agent_run_interrupted)) return "interrupted";
  if (marked(metadata?.agent_run_stopped)) return "stopped";
  return null;
}
