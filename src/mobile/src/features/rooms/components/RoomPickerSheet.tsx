import React, { useState } from "react";

import { Door } from "phosphor-react-native";
import { amenityLine, seatsLabel } from "@shared/lib/roomFacts";
import type { SerializedRoom } from "@features/rooms/roomSerializer";
import { useAvailableRoomIds, useRooms } from "@features/rooms/useRooms";
import { BottomSheet } from "@shared/components/BottomSheet";
import { EmptyState } from "@shared/components/EmptyState";
import { ErrorState } from "@shared/components/ErrorState";
import { LoadingState } from "@shared/components/LoadingState";
import { NoMatches } from "@shared/components/NoMatches";
import { SheetHeader } from "@shared/components/SheetHeader";
import { SheetRow } from "@shared/components/SheetRow";
import { SheetScroll } from "@shared/components/SheetScroll";
import { SheetSearchBar } from "@shared/components/SheetSearchBar";
import { StatusPill } from "@shared/components/StatusPill";

function roomSubtitle(room: SerializedRoom): string {
  return [
    room.location || [room.building, room.floor].filter(Boolean).join(" "),
    room.capacity > 0 ? seatsLabel(room.capacity) : "",
    amenityLine(room.amenities),
  ]
    .filter(Boolean)
    .join(" \u00b7 ");
}

export function RoomPickerSheet({
  visible,
  onClose,
  selectedRoomId,
  onSelect,
  startIso,
  endIso,
}: {
  visible: boolean;
  onClose: () => void;
  selectedRoomId: string | null;
  onSelect: (roomId: string | null) => void;
  startIso?: string;
  endIso?: string;
}) {
  const [query, setQuery] = useState("");
  const rooms = useRooms();
  const available = useAvailableRoomIds(
    visible ? startIso : undefined,
    visible ? endIso : undefined,
  );

  const text = query.trim().toLowerCase();
  const shown = (rooms.data ?? []).filter(
    (room) => room.name.toLowerCase().includes(text) || room.location.toLowerCase().includes(text),
  );
  const pick = (roomId: string | null) => {
    onSelect(roomId);
    onClose();
  };

  return (
    <BottomSheet visible={visible} onClose={onClose}>
      <SheetHeader title="Room" />
      <SheetSearchBar value={query} onChangeText={setQuery} placeholder="Search rooms" />
      <SheetScroll>
        {rooms.isPending ? <LoadingState rows={4} leading="none" /> : null}
        {rooms.isLoadingError ? <ErrorState onRetry={() => void rooms.refetch()} /> : null}
        {rooms.data && !text ? (
          <SheetRow title="None" muted selected={!selectedRoomId} onPress={() => pick(null)} />
        ) : null}
        {shown.map((room) => {
          // A busy room can still be picked. The server judges a clash, and the event on the move
          // may be the one that holds the room.
          const busy = available.data ? !available.data.has(room.id) : false;
          return (
            <SheetRow
              key={room.id}
              icon={Door}
              title={room.name}
              subtitle={roomSubtitle(room) || undefined}
              trailing={busy ? <StatusPill label="Busy" tone="danger" /> : undefined}
              selected={selectedRoomId === room.id}
              onPress={() => pick(room.id)}
            />
          );
        })}
        {rooms.data && shown.length === 0 ? (
          text ? (
            <NoMatches query={text} />
          ) : (
            <EmptyState
              icon={Door}
              title="No rooms yet"
              text="An administrator adds the rooms you can book."
            />
          )
        ) : null}
      </SheetScroll>
    </BottomSheet>
  );
}
