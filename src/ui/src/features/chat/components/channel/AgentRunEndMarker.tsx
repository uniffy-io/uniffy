import { Stop, WarningCircle } from "@phosphor-icons/react";

import type { AgentRunEnd } from "@/features/chat/utils/agentRunEnd";

const MARKERS = {
  stopped: { icon: Stop, label: "Response stopped" },
  interrupted: { icon: WarningCircle, label: "Response interrupted" },
} as const;

interface AgentRunEndMarkerProps {
  end: AgentRunEnd;
  messageId: string;
}

export function AgentRunEndMarker({ end, messageId }: AgentRunEndMarkerProps) {
  const { icon: Icon, label } = MARKERS[end];
  return (
    <div
      className="mt-1 inline-flex items-center gap-1 rounded-full bg-muted/60 px-2 py-0.5 text-[11px] text-muted-foreground"
      data-testid={`chat-message-${end}-${messageId}`}
    >
      <Icon size={10} weight="fill" />
      {label}
    </div>
  );
}
