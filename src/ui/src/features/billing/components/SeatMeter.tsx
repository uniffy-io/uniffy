import { Meter } from "@/components/ui/meter";

/**
 * Seats are bought to match the team, so a full bar is the normal state and stays on the accent;
 * only seats taken above the cap turn it red.
 */
export function SeatMeter({
  used,
  cap,
  label = "Seats in use",
  size = "md",
}: {
  used: number;
  cap: number;
  label?: string;
  size?: "sm" | "md";
}) {
  return (
    <Meter
      value={used}
      max={cap}
      label={label}
      fillClassName={used > cap ? "bg-red-500" : "bg-primary"}
      size={size}
    />
  );
}
