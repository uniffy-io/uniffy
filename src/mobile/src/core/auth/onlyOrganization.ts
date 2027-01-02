import type { ListMyOrganizationsResponse } from "@uniffy/proto/organizations/v1/organizations_pb";

type OrganizationRef = { id: string; slug: string };

/** The one organization a person can open, or null when there is a choice to make. */
export function onlyOrganization(
  response: Pick<ListMyOrganizationsResponse, "organizations">,
): OrganizationRef | null {
  const [only, ...others] = response.organizations;
  if (!only?.organization || others.length > 0 || only.suspended) return null;
  return { id: only.organization.id, slug: only.organization.slug };
}
