import { createClient } from "@connectrpc/connect";
import type { MessageInitShape } from "@bufbuild/protobuf";
import { OrganizationRole } from "@uniffy/proto/common/v1/common_pb";
import { OrganizationsService } from "@uniffy/proto/organizations/v1/organizations_pb";
import { UsersService, type DeleteMyAccountRequestSchema } from "@uniffy/proto/users/v1/users_pb";
import { SLOW_RPC_TIMEOUT_MS } from "@core/api/baseFetch";
import { transport } from "@core/api/transport";
import type { OwnerCandidatePages } from "@features/you/accountDeletionSerializer";

const usersClient = createClient(UsersService, transport);
const organizationsClient = createClient(OrganizationsService, transport);

const OWNER_CANDIDATES_PAGE_SIZE = 50;

export const accountDeletionApi = {
  getPreview: () => usersClient.getAccountDeletionPreview({}),

  // The server ends every session and stages the erasure of solely owned organizations before
  // it answers, and a deadline that fires first would report a failure for a deletion that held.
  deleteMyAccount: (request: MessageInitShape<typeof DeleteMyAccountRequestSchema>) =>
    usersClient.deleteMyAccount(request, { timeoutMs: SLOW_RPC_TIMEOUT_MS }),

  /**
   * Members of the organization the session is in; the server refuses any other organization. It
   * lists the newest members first, so early admins only show when asked for by role.
   */
  listOwnerCandidates: async ({
    organizationId,
    search,
  }: {
    organizationId: string;
    search?: string;
  }): Promise<OwnerCandidatePages> => {
    const firstPage = (roleFilter?: OrganizationRole) =>
      organizationsClient.listMembers({
        organizationId,
        roleFilter,
        search: search || undefined,
        pagination: { page: 1, pageSize: OWNER_CANDIDATES_PAGE_SIZE },
      });
    const [admins, members] = await Promise.all([firstPage(OrganizationRole.ADMIN), firstPage()]);
    return { admins, members };
  },

  transferOwnership: ({
    organizationId,
    newOwnerUserId,
  }: {
    organizationId: string;
    newOwnerUserId: string;
  }) => organizationsClient.transferOwnership({ organizationId, newOwnerUserId }),
};
