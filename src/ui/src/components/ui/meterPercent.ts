/**
 * Share of the limit taken, 0 to 100. A null limit means there is none, so the track stays empty;
 * a zero limit with anything taken reads as full.
 */
export function meterPercent(value: number, max: number | null): number {
  if (max === null) return 0;
  if (max <= 0) return value > 0 ? 100 : 0;
  return Math.min(100, Math.max(0, (value / max) * 100));
}
