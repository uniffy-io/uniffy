import { useMemo } from "react";
import { useAgentModels, useAgents, useAgentTools } from "@features/agents/useAgents";
import type { SerializedChannel, SerializedMessage } from "@features/chat/chatSerializer";
import { isUnsent } from "@features/chat/sendState";
import { useChannelAgentConfig } from "@features/chat/useChannelAgentConfig";
import { useRunningAgents } from "@features/chat/useChatStream";

/** The agents of a conversation: who they are, who works now and which model answers. */
export function useChannelAgents(
  channelId: string,
  channel: SerializedChannel | undefined,
  messages: SerializedMessage[],
) {
  const agentsQuery = useAgents();
  // Fills the label store the tool panes subscribe to; nothing here renders it.
  useAgentTools();
  // Stream-fed run state when the stream is connected; falls back to the
  // last-message heuristic on polling (agent DMs only - group channels have
  // no reliable heuristic without the stream).
  const streamRunningAgents = useRunningAgents(channelId);
  // Keyed on the two channel fields it reads rather than the channel object: a
  // refetch that changes the object identity would otherwise hand every consumer
  // a fresh array and cost them their own memoization.
  // eslint-disable-next-line react/react-compiler
  const runningAgentIds = useMemo(() => {
    if (streamRunningAgents !== undefined) return streamRunningAgents;
    const newest = messages.find((message) => !isUnsent(message));
    const dmFallbackRunning = channel?.isAgentDm && newest?.senderType === "USER";
    return dmFallbackRunning && channel?.agentId ? [channel.agentId] : [];
  }, [streamRunningAgents, channel?.isAgentDm, channel?.agentId, messages]);

  const agentById = useMemo(
    () => new Map((agentsQuery.data ?? []).map((agent) => [agent.id, agent])),
    [agentsQuery.data],
  );

  const dmAgentId = channel?.isAgentDm ? (channel.agentId ?? "") : "";
  const dmAgent = dmAgentId ? agentById.get(dmAgentId) : undefined;
  const agentConfigQuery = useChannelAgentConfig(channelId, dmAgentId, !!dmAgentId);
  const dmModelOverride = agentConfigQuery.data?.modelOverride ?? "";
  // Shares its cache entry with the model sheet, so naming the active model in
  // the composer costs no extra request.
  const dmModelsQuery = useAgentModels(dmAgent?.primaryProviderKeyId ?? "", !!dmAgentId);
  const dmModelLabel = useMemo(() => {
    const active = dmModelOverride || dmAgent?.primaryModel || "";
    if (!active) return "Default";
    return dmModelsQuery.data?.find((m) => m.id === active)?.displayName || active;
  }, [dmModelOverride, dmAgent?.primaryModel, dmModelsQuery.data]);

  return { agentById, runningAgentIds, dmAgentId, dmAgent, dmModelLabel };
}
