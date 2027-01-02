const HALF_DAY = 12 * 60;

/** "4:30" while someone types "430". */
export function typedClock(text: string): string {
  const digits = text.replace(/\D/g, "").slice(0, 4);
  return digits.length > 2 ? `${digits.slice(0, -2)}:${digits.slice(-2)}` : digits;
}

/** Digits of a time on the 12 hour clock, without its half of the day. */
export function clockDigits(minutes: number): string {
  const hour = Math.floor(minutes / 60) % 12 || 12;
  return `${hour}:${String(minutes % 60).padStart(2, "0")}`;
}

/**
 * Minutes since midnight of a typed time, or null while it is none. The half of the day decides up
 * to 12. An hour that only a 24 hour clock has needs no half.
 */
export function minutesOfTyped(text: string, afternoon: boolean): number | null {
  const match = /^(\d{1,2}):(\d{2})$/.exec(text);
  if (!match) return null;
  const [hour, minute] = [Number(match[1]), Number(match[2])];
  if (hour > 23 || minute > 59) return null;
  if (hour === 0 || hour > 12) return hour * 60 + minute;
  return (hour % 12) * 60 + minute + (afternoon ? HALF_DAY : 0);
}
