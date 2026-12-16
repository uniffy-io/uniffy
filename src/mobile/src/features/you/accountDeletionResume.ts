let resumeOrganizationId: string | null = null;

/**
 * A new owner is chosen from inside the organization that needs one, and switching organizations
 * resets every screen. The deletion flow names the organization it is switching to here, so the
 * switch reopens the flow instead of stranding the person on the home screen.
 */
export function resumeAccountDeletionIn(organizationId: string | null): void {
  resumeOrganizationId = organizationId;
}

/** True once, and only for a switch that landed in the organization the flow asked for. */
export function takeAccountDeletionResume(organizationId: string | null): boolean {
  const resume = resumeOrganizationId !== null && resumeOrganizationId === organizationId;
  resumeOrganizationId = null;
  return resume;
}
