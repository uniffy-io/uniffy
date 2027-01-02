import React from "react";
import { BottomSheet } from "@shared/components/BottomSheet";
import { AgentMemoryPanel } from "@features/agents/components/AgentMemoryPanel";
import type { MemorySubject } from "@features/agents/memorySerializer";

/** What an agent remembers in one conversation. */
export function AgentMemorySheet({
  visible,
  subject,
  isModerator,
  onClose,
}: {
  visible: boolean;
  subject: MemorySubject;
  isModerator: boolean;
  onClose: () => void;
}) {
  return (
    <BottomSheet visible={visible} onClose={onClose} style={{ height: "80%" }}>
      <AgentMemoryPanel subject={subject} isModerator={isModerator} enabled={visible} />
    </BottomSheet>
  );
}
