import React, { useMemo, useState } from "react";
import { ActivityIndicator, FlatList } from "react-native";
import { Robot } from "phosphor-react-native";
import { Avatar } from "@shared/components/Avatar";
import { BottomSheet } from "@shared/components/BottomSheet";
import { EmptyState } from "@shared/components/EmptyState";
import { ErrorState } from "@shared/components/ErrorState";
import { LoadingState } from "@shared/components/LoadingState";
import { NoMatches } from "@shared/components/NoMatches";
import { SheetHeader } from "@shared/components/SheetHeader";
import { useSheetScrollStyles } from "@shared/components/SheetScroll";
import { SheetRow } from "@shared/components/SheetRow";
import { SheetSearchBar } from "@shared/components/SheetSearchBar";
import { useTheme } from "@shared/hooks/useTheme";
import { useAgents } from "@features/agents/useAgents";

/** Always starts a fresh chat; several chats with the same agent is supported. */
export function NewAgentChatSheet({
  visible,
  pendingId,
  onClose,
  onPick,
}: {
  visible: boolean;
  pendingId: string | null;
  onClose: () => void;
  onPick: (agentId: string) => void;
}) {
  const T = useTheme();
  const agentsQuery = useAgents();
  const [search, setSearch] = useState("");
  const scrollStyles = useSheetScrollStyles();
  const agents = useMemo(() => {
    const q = search.trim().toLowerCase();
    return (agentsQuery.data ?? [])
      .filter((agent) => !q || agent.name.toLowerCase().includes(q))
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [agentsQuery.data, search]);

  return (
    <BottomSheet visible={visible} onClose={onClose} style={{ height: "80%" }}>
      <SheetHeader title="New agent chat" />
      <SheetSearchBar value={search} onChangeText={setSearch} placeholder="Search agents" />
      <FlatList
        data={agents}
        keyExtractor={(agent) => agent.id}
        {...scrollStyles}
        keyboardShouldPersistTaps="handled"
        renderItem={({ item }) => (
          <SheetRow
            leading={
              <Avatar name={item.name} emoji={item.avatarEmoji || undefined} isAgent size={40} />
            }
            title={item.name}
            subtitle={item.description}
            disabled={pendingId !== null}
            trailing={
              pendingId === item.id ? <ActivityIndicator size="small" color={T.textDim} /> : null
            }
            onPress={() => onPick(item.id)}
          />
        )}
        ListEmptyComponent={
          agentsQuery.isError ? (
            <ErrorState
              onRetry={() => void agentsQuery.refetch()}
              retrying={agentsQuery.isFetching}
            />
          ) : agentsQuery.isPending ? (
            <LoadingState rows={4} leading="person" />
          ) : search ? (
            <NoMatches text="Try another name." />
          ) : (
            <EmptyState
              icon={Robot}
              title="No agents yet"
              text="Agents are set up in the web app."
            />
          )
        }
      />
    </BottomSheet>
  );
}
