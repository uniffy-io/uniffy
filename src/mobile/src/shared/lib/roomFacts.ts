// A fixed space, so a line never ends with "Seats" alone.
export function seatsLabel(capacity: number): string {
  return `Seats\u00a0${capacity}`;
}

/** "Video, projector, TV". The server keeps them as short lowercase words. */
export function amenityLine(amenities: readonly string[]): string {
  const line = amenities.map((name) => (name.toLowerCase() === "tv" ? "TV" : name)).join(", ");
  return line.charAt(0).toUpperCase() + line.slice(1);
}

/** Whether a typed place only repeats the booked room, as the web fills it in with the room. */
export function repeatsRoom(location: string, room: { name?: string; location?: string }): boolean {
  const known = `${room.name ?? ""}, ${room.location ?? ""}`.toLowerCase();
  const parts = location
    .toLowerCase()
    .split(/[,()\u00b7]/)
    .map((part) => part.trim())
    .filter(Boolean);
  return !!room.name && parts.every((part) => known.includes(part));
}
