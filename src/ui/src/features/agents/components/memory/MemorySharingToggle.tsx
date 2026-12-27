import { useEffect } from "react";
import { useAppDispatch, useAppSelector } from "@/app/hooks";
import { SettingGroup, SettingRow } from "@/components/ui/settings";
import { ToggleSwitch } from "@/components/ui/toggle-switch";
import { selectMemorySharing } from "@/features/agents/store/agentMemoriesSlice";
import {
  fetchMemorySharing,
  updateMemorySharing,
} from "@/features/agents/store/agentMemoriesThunks";

export function MemorySharingToggle() {
  const dispatch = useAppDispatch();
  const sharing = useAppSelector(selectMemorySharing);

  useEffect(() => {
    if (!sharing.loaded) {
      dispatch(fetchMemorySharing());
    }
  }, [dispatch, sharing.loaded]);

  return (
    <SettingGroup>
      <SettingRow
        title="Use my personal memory in shared spaces"
        description={
          sharing.orgAllows
            ? "Agents you trigger in channels and shared sessions can read these memories, and replies others see may draw on them. Agents never save personal memory from shared spaces."
            : "Disabled by your organization."
        }
      >
        <ToggleSwitch
          ariaLabel="Use my personal memory in shared spaces"
          enabled={sharing.useInSharedSpaces}
          disabled={!sharing.loaded || !sharing.orgAllows}
          onChange={(enabled) => dispatch(updateMemorySharing({ useInSharedSpaces: enabled }))}
        />
      </SettingRow>
    </SettingGroup>
  );
}
