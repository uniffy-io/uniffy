import { useEffect, useState, useCallback, useMemo } from "react";
import {
  Plus,
  Door,
  PencilSimple,
  ShareNetwork,
  Trash,
  Users,
  MapPin,
  Circle,
} from "@phosphor-icons/react";
import { useDocumentTitle } from "@/shared/hooks/useDocumentTitle";
import { useAppSelector, useAppDispatch } from "@/app/hooks";
import { ContentType } from "@uniffy/proto/common/v1/common_pb";
import { useAccessPolicyDialog } from "@/features/permissions";
import { roleCanEdit, roleCanDelete, roleCanManage } from "@/shared/utils/contentRoles";
import { cn } from "@/shared/utils/cn";
import { initializeRoomsData, deleteRoom, fetchBookings } from "@/features/rooms/store/roomsThunks";
import {
  selectAllRooms,
  selectRoomsLoading,
  selectRoomFilters,
  selectRoomBookings,
  setFilters,
  clearFilters,
} from "@/features/rooms/store/roomsSlice";
import type { Room, RoomType, RoomStatus } from "@/features/rooms/types";
import { ROOM_TYPE_LABELS, ROOM_STATUS_LABELS } from "@/features/rooms/types";
import { ROOM_STATUS_STYLES } from "@/features/rooms/constants";
import { RoomFormModal } from "@/features/rooms/components/modals/RoomFormModal";
import { BookingModal } from "@/features/rooms/components/modals/BookingModal";
import { RoomDetailPanel } from "@/features/rooms/components/detail/RoomDetailPanel";
import { Select } from "@/components/ui/select";
import { SearchField } from "@/components/ui/search-field";
import { PageHeader, PageContainer } from "@/components/ui/page";
import { Drawer } from "@/components/ui/drawer";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import {
  Table,
  TableBody,
  TableCell,
  TableEmpty,
  TableHead,
  TableHeader,
  TableLoading,
  TableRow,
} from "@/components/ui/table";

type AvailabilityFilter = "all" | "available" | "booked";

export function RoomsPage() {
  const dispatch = useAppDispatch();
  useDocumentTitle("Rooms");

  const currentOrganizationId = useAppSelector((state) => state.auth.currentOrganizationId);
  const currentUserId = useAppSelector((state) => state.auth.user?.id);
  const { openFor: openAccessPolicyDialog } = useAccessPolicyDialog();
  const rooms = useAppSelector(selectAllRooms);
  const loading = useAppSelector(selectRoomsLoading);
  const filters = useAppSelector(selectRoomFilters);
  const bookings = useAppSelector(selectRoomBookings);

  const [searchQuery, setSearchQuery] = useState("");
  const [formOpen, setFormOpen] = useState(false);
  const [editingRoom, setEditingRoom] = useState<Room | undefined>(undefined);
  const [roomToDelete, setRoomToDelete] = useState<Room | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);
  const [availabilityFilter, setAvailabilityFilter] = useState<AvailabilityFilter>("all");
  const [selectedRoomId, setSelectedRoomId] = useState<string | null>(null);
  const [bookingModalOpen, setBookingModalOpen] = useState(false);

  const bookedRoomIds = useMemo(() => {
    const now = new Date();
    const ids = new Set<string>();
    for (const booking of bookings) {
      if (booking.status !== "confirmed") continue;
      const start = new Date(booking.startTime);
      const end = new Date(booking.endTime);
      if (start <= now && end > now) {
        ids.add(booking.roomId);
      }
    }
    return ids;
  }, [bookings]);

  const filteredRooms = useMemo(() => {
    if (availabilityFilter === "all") return rooms;
    return rooms.filter((room) => {
      const isBooked = bookedRoomIds.has(room.id);
      return availabilityFilter === "booked" ? isBooked : !isBooked;
    });
  }, [rooms, availabilityFilter, bookedRoomIds]);

  useEffect(() => {
    if (!currentOrganizationId) return;
    dispatch(
      initializeRoomsData({
        organizationId: currentOrganizationId,
        searchQuery: filters.searchQuery || undefined,
        roomType: filters.roomType || undefined,
        status: filters.status || undefined,
      }),
    );
  }, [dispatch, currentOrganizationId, filters]);

  useEffect(() => {
    if (!currentOrganizationId) return;
    const now = new Date();
    const startOfDay = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const endOfDay = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
    dispatch(
      fetchBookings({
        organizationId: currentOrganizationId,
        startDate: startOfDay.toISOString(),
        endDate: endOfDay.toISOString(),
      }),
    );
  }, [dispatch, currentOrganizationId]);

  const handleSearch = useCallback(
    (query: string) => {
      setSearchQuery(query);
      dispatch(setFilters({ searchQuery: query }));
    },
    [dispatch],
  );

  const handleCreateRoom = useCallback(() => {
    setEditingRoom(undefined);
    setFormOpen(true);
  }, []);

  const handleEditRoom = useCallback((room: Room) => {
    setEditingRoom(room);
    setFormOpen(true);
  }, []);

  const handleDeleteRoom = useCallback((room: Room) => {
    setRoomToDelete(room);
  }, []);

  const confirmDeleteRoom = useCallback(async () => {
    if (!roomToDelete || !currentOrganizationId) return;
    setIsDeleting(true);
    await dispatch(deleteRoom({ roomId: roomToDelete.id, organizationId: currentOrganizationId }));
    setIsDeleting(false);
    setRoomToDelete(null);
  }, [dispatch, roomToDelete, currentOrganizationId]);

  const handleFormClose = useCallback(() => {
    setFormOpen(false);
    setEditingRoom(undefined);
  }, []);

  const handleRowClick = useCallback((room: Room) => {
    setSelectedRoomId(room.id);
  }, []);

  const handleCloseDetail = useCallback(() => {
    setSelectedRoomId(null);
  }, []);

  const handleBookFromDetail = useCallback(() => {
    setBookingModalOpen(true);
  }, []);

  const handleBookingModalClose = useCallback(() => {
    setBookingModalOpen(false);
  }, []);

  const handleClearFilters = useCallback(() => {
    dispatch(clearFilters());
    setSearchQuery("");
    setAvailabilityFilter("all");
  }, [dispatch]);

  const hasActiveFilters = !!(
    filters.roomType ||
    filters.status ||
    filters.searchQuery ||
    availabilityFilter !== "all"
  );

  const typeFilters: { value: RoomType | null; label: string }[] = [
    { value: null, label: "All" },
    ...Object.entries(ROOM_TYPE_LABELS).map(([key, label]) => ({
      value: key as RoomType,
      label,
    })),
  ];

  const statusFilters: { value: RoomStatus | null; label: string }[] = [
    { value: null, label: "All" },
    ...Object.entries(ROOM_STATUS_LABELS).map(([key, label]) => ({
      value: key as RoomStatus,
      label,
    })),
  ];

  const availableCount = rooms.filter((r) => !bookedRoomIds.has(r.id)).length;
  const bookedCount = rooms.filter((r) => bookedRoomIds.has(r.id)).length;

  return (
    <PageContainer>
      <PageHeader title="Rooms">
        <Button size="md" onClick={handleCreateRoom}>
          <Plus size={16} weight="bold" />
          New room
        </Button>
      </PageHeader>

      <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center md:gap-4">
        <SearchField
          value={searchQuery}
          onChange={handleSearch}
          placeholder="Search rooms..."
          containerClassName="flex-1 max-w-sm sm:min-w-48"
        />
        <Select
          ariaLabel="Type"
          value={String(filters.roomType ?? "")}
          onChange={(key) =>
            dispatch(
              setFilters({
                roomType: typeFilters.find((f) => String(f.value ?? "") === key)?.value ?? null,
              }),
            )
          }
          options={typeFilters.map((f) => ({
            value: String(f.value ?? ""),
            label: f.value === null ? "All types" : f.label,
          }))}
        />
        <Select
          ariaLabel="Status"
          value={String(filters.status ?? "")}
          onChange={(key) =>
            dispatch(
              setFilters({
                status: statusFilters.find((f) => String(f.value ?? "") === key)?.value ?? null,
              }),
            )
          }
          options={statusFilters.map((f) => ({
            value: String(f.value ?? ""),
            label: f.value === null ? "All statuses" : f.label,
          }))}
        />
        <Select
          ariaLabel="Availability"
          value={availabilityFilter}
          onChange={setAvailabilityFilter}
          options={[
            { value: "all", label: "Any availability" },
            { value: "available", label: `Available (${availableCount})` },
            { value: "booked", label: `Booked (${bookedCount})` },
          ]}
        />
        {hasActiveFilters && (
          <Button variant="ghost" size="md" onClick={handleClearFilters}>
            Clear filters
          </Button>
        )}
      </div>

      <Table>
        <TableHeader>
          <TableRow hoverable={false}>
            <TableHead>Name</TableHead>
            <TableHead className="hidden md:table-cell">Type</TableHead>
            <TableHead className="hidden sm:table-cell">Location</TableHead>
            <TableHead align="center" className="hidden lg:table-cell">
              Capacity
            </TableHead>
            <TableHead>Status</TableHead>
            <TableHead align="center">Availability</TableHead>
            <TableHead align="right">Actions</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {loading.rooms ? (
            <TableLoading colSpan={7} message="Loading rooms..." />
          ) : filteredRooms.length === 0 ? (
            <TableEmpty
              colSpan={7}
              icon={<Door size={48} weight="duotone" />}
              title="No rooms found"
              description={
                hasActiveFilters
                  ? "Try adjusting your filters"
                  : "Create your first room to get started"
              }
              action={
                !hasActiveFilters && (
                  <Button variant="outline" size="sm" onClick={handleCreateRoom}>
                    <Plus size={14} className="mr-1" />
                    New room
                  </Button>
                )
              }
            />
          ) : (
            filteredRooms.map((room) => {
              const isBooked = bookedRoomIds.has(room.id);
              return (
                <TableRow
                  key={room.id}
                  className={cn("cursor-pointer", selectedRoomId === room.id && "bg-primary/5")}
                  onClick={() => handleRowClick(room)}
                >
                  <TableCell>
                    <div className="flex items-center gap-2">
                      <Door size={16} weight="duotone" className="text-muted-foreground shrink-0" />
                      <div>
                        <p className="font-medium text-foreground sm:whitespace-nowrap">
                          {room.name}
                        </p>
                        <p className="text-xs text-muted-foreground md:hidden">
                          {ROOM_TYPE_LABELS[room.roomType]}
                        </p>
                      </div>
                    </div>
                  </TableCell>
                  <TableCell className="hidden md:table-cell">
                    <Badge variant="secondary" className="whitespace-nowrap text-xs">
                      {ROOM_TYPE_LABELS[room.roomType]}
                    </Badge>
                  </TableCell>
                  <TableCell className="hidden sm:table-cell text-muted-foreground">
                    <div className="flex items-center gap-1.5">
                      <MapPin size={14} className="shrink-0" />
                      <span className="truncate max-w-[160px]">
                        {[room.building, room.floor, room.location].filter(Boolean).join(", ") ||
                          "-"}
                      </span>
                    </div>
                  </TableCell>
                  <TableCell align="center" className="hidden lg:table-cell">
                    {room.capacity > 0 ? (
                      <span className="flex items-center justify-center gap-1 text-muted-foreground">
                        <Users size={14} />
                        {room.capacity}
                      </span>
                    ) : (
                      <span className="text-muted-foreground">-</span>
                    )}
                  </TableCell>
                  <TableCell>
                    <span
                      className={cn(
                        "inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium",
                        ROOM_STATUS_STYLES[room.status]?.bg,
                      )}
                    >
                      {ROOM_STATUS_LABELS[room.status]}
                    </span>
                  </TableCell>
                  <TableCell align="center">
                    {room.status === "active" ? (
                      <span
                        className={cn(
                          "inline-flex items-center gap-1.5 text-xs font-medium",
                          isBooked
                            ? "text-red-600 dark:text-red-400"
                            : "text-green-600 dark:text-green-400",
                        )}
                      >
                        <Circle size={8} weight="fill" />
                        {isBooked ? "Booked" : "Available"}
                      </span>
                    ) : (
                      <span className="text-xs text-muted-foreground">-</span>
                    )}
                  </TableCell>
                  <TableCell align="right">
                    <div className="flex items-center justify-end gap-1">
                      {(roleCanManage(room.userRole) || room.ownerId === currentUserId) && (
                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                            openAccessPolicyDialog(
                              ContentType.ROOM,
                              room.id,
                              room.name,
                              room.userRole,
                            );
                          }}
                          className="rounded-md p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground transition-colors"
                          title="Share"
                        >
                          <ShareNetwork size={16} />
                        </button>
                      )}
                      {(roleCanEdit(room.userRole) || room.ownerId === currentUserId) && (
                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                            handleEditRoom(room);
                          }}
                          className="rounded-md p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground transition-colors"
                          title="Edit room"
                        >
                          <PencilSimple size={16} />
                        </button>
                      )}
                      {(roleCanDelete(room.userRole) || room.ownerId === currentUserId) && (
                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                            handleDeleteRoom(room);
                          }}
                          className="rounded-md p-1.5 text-muted-foreground hover:bg-red-100 hover:text-red-600 dark:hover:bg-red-900/30 dark:hover:text-red-400 transition-colors"
                          title="Delete room"
                        >
                          <Trash size={16} />
                        </button>
                      )}
                    </div>
                  </TableCell>
                </TableRow>
              );
            })
          )}
        </TableBody>
      </Table>

      <RoomFormModal isOpen={formOpen} onClose={handleFormClose} room={editingRoom} />

      <ConfirmDialog
        isOpen={!!roomToDelete}
        onClose={() => setRoomToDelete(null)}
        onConfirm={confirmDeleteRoom}
        title="Delete Room"
        message={`Are you sure you want to delete "${roomToDelete?.name}"? This action cannot be undone.`}
        confirmLabel="Delete"
        variant="danger"
        loading={isDeleting}
      />

      <Drawer
        open={!!selectedRoomId}
        onClose={handleCloseDetail}
        side="right"
        className="w-96"
        showClose={false}
        ariaLabel="Room details"
      >
        {selectedRoomId && (
          <RoomDetailPanel
            roomId={selectedRoomId}
            onClose={handleCloseDetail}
            onBook={handleBookFromDetail}
          />
        )}
      </Drawer>

      {selectedRoomId && (
        <BookingModal
          isOpen={bookingModalOpen}
          onClose={handleBookingModalClose}
          roomId={selectedRoomId}
          roomName={rooms.find((r) => r.id === selectedRoomId)?.name}
        />
      )}
    </PageContainer>
  );
}
