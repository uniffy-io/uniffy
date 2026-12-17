/**
 * Effective display timezone: the user's stored preference when set, the
 * browser zone otherwise. Kept as module state (synced from the settings
 * store) so non-React date utils can read it without a hook.
 */

let preferredTimeZone: string | null = null;

// Resolving the zone builds a formatter, which costs tens of microseconds; date helpers ask
// for it on every call, so a long list rendered thousands of formatters. The zone only changes
// when the device moves, so a minute of staleness is invisible.
const BROWSER_ZONE_TTL_MS = 60_000;
let browserTimeZone: { zone: string; readAt: number } | null = null;

export function getBrowserTimeZone(): string {
  const now = Date.now();
  if (!browserTimeZone || now - browserTimeZone.readAt > BROWSER_ZONE_TTL_MS) {
    browserTimeZone = { zone: Intl.DateTimeFormat().resolvedOptions().timeZone, readAt: now };
  }
  return browserTimeZone.zone;
}

export function setPreferredTimeZone(timeZone: string | null): void {
  preferredTimeZone = timeZone || null;
}

export function getPreferredTimeZone(): string | null {
  return preferredTimeZone;
}

export function getEffectiveTimeZone(): string {
  return preferredTimeZone ?? getBrowserTimeZone();
}

/** Zone id as a reader sees it ("Europe/Sofia"). Underscores are the only change,
 *  so the label matches the id shown in the settings picker. */
export function formatTimeZoneLabel(timeZone: string = getEffectiveTimeZone()): string {
  return timeZone.replace(/_/g, " ");
}
