import { createClient } from "@connectrpc/connect";
import { transport } from "@/config/api";
import {
  SystemOrganizationsService,
  SystemUsersService,
  CancelUserDeletionRequestSchema,
  CreateOrganizationRequestSchema,
  CreateUserRequestSchema,
  DeleteOrganizationRequestSchema,
  ForceLogoutUserRequestSchema,
  GetOrganizationRequestSchema,
  GetUserRequestSchema,
  HoldUserDeletionRequestSchema,
  ListOrganizationsRequestSchema,
  ListUsersRequestSchema,
  ReleaseUserDeletionRequestSchema,
  RestoreOrganizationRequestSchema,
  ScheduleUserDeletionRequestSchema,
  SetSystemAdminRequestSchema,
  SuspendOrganizationRequestSchema,
  TransferOrganizationOwnershipRequestSchema,
  UnsuspendOrganizationRequestSchema,
  UpdateOrganizationRequestSchema,
  UpdateUserRequestSchema,
} from "@uniffy/proto/superadmin/v1/system_directory_pb";
import type { MessageInitShape } from "@bufbuild/protobuf";

const orgsClient = createClient(SystemOrganizationsService, transport);
const usersClient = createClient(SystemUsersService, transport);

export const platformOrgsApi = {
  list: async (request: MessageInitShape<typeof ListOrganizationsRequestSchema>) =>
    orgsClient.listOrganizations(request),

  get: async (request: MessageInitShape<typeof GetOrganizationRequestSchema>) =>
    orgsClient.getOrganization(request),

  create: async (request: MessageInitShape<typeof CreateOrganizationRequestSchema>) =>
    orgsClient.createOrganization(request),

  update: async (request: MessageInitShape<typeof UpdateOrganizationRequestSchema>) =>
    orgsClient.updateOrganization(request),

  suspend: async (request: MessageInitShape<typeof SuspendOrganizationRequestSchema>) =>
    orgsClient.suspendOrganization(request),

  unsuspend: async (request: MessageInitShape<typeof UnsuspendOrganizationRequestSchema>) =>
    orgsClient.unsuspendOrganization(request),

  delete: async (request: MessageInitShape<typeof DeleteOrganizationRequestSchema>) =>
    orgsClient.deleteOrganization(request),

  restore: async (request: MessageInitShape<typeof RestoreOrganizationRequestSchema>) =>
    orgsClient.restoreOrganization(request),

  /** Works on a suspended organization. A wrong password or code leaves the session valid. */
  transferOwnership: async (
    request: MessageInitShape<typeof TransferOrganizationOwnershipRequestSchema>,
  ) => orgsClient.transferOrganizationOwnership(request),
};

export const platformUsersApi = {
  list: async (request: MessageInitShape<typeof ListUsersRequestSchema>) =>
    usersClient.listUsers(request),

  get: async (request: MessageInitShape<typeof GetUserRequestSchema>) =>
    usersClient.getUser(request),

  create: async (request: MessageInitShape<typeof CreateUserRequestSchema>) =>
    usersClient.createUser(request),

  update: async (request: MessageInitShape<typeof UpdateUserRequestSchema>) =>
    usersClient.updateUser(request),

  forceLogout: async (request: MessageInitShape<typeof ForceLogoutUserRequestSchema>) =>
    usersClient.forceLogoutUser(request),

  setSystemAdmin: async (request: MessageInitShape<typeof SetSystemAdminRequestSchema>) =>
    usersClient.setSystemAdmin(request),

  /** Locks the account and ends its sessions at once; refused for the caller's own account. */
  scheduleDeletion: async (request: MessageInitShape<typeof ScheduleUserDeletionRequestSchema>) =>
    usersClient.scheduleUserDeletion(request),

  cancelDeletion: async (request: MessageInitShape<typeof CancelUserDeletionRequestSchema>) =>
    usersClient.cancelUserDeletion(request),

  /** Refused with reason `account_erasure_started` once the erasure runs. */
  holdDeletion: async (request: MessageInitShape<typeof HoldUserDeletionRequestSchema>) =>
    usersClient.holdUserDeletion(request),

  releaseDeletion: async (request: MessageInitShape<typeof ReleaseUserDeletionRequestSchema>) =>
    usersClient.releaseUserDeletion(request),
};
