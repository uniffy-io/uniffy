import { createClient } from "@connectrpc/connect";
import { SLOW_RPC_TIMEOUT_MS, unaryTransport } from "@/config/api";
import type { MessageInitShape } from "@bufbuild/protobuf";
import { DeleteMyAccountRequestSchema, UsersService } from "@uniffy/proto/users/v1/users_pb";
import type { UserProfile } from "@uniffy/proto/users/v1/users_pb";

const usersClient = createClient(UsersService, unaryTransport);

export const usersApi = {
  updateMyProfile: async (fields: {
    pronouns?: string;
    accentColor?: string;
    fontFamily?: string;
  }): Promise<UserProfile> => {
    const response = await usersClient.updateMyProfile(fields);
    if (!response.user) throw new Error("user missing in UpdateMyProfile response");
    return response.user;
  },

  uploadAvatar: async (imageData: Uint8Array, filename: string): Promise<UserProfile> => {
    const response = await usersClient.uploadAvatar({
      imageData: new Uint8Array(imageData),
      filename,
    });
    if (!response.user) throw new Error("user missing in UploadAvatar response");
    return response.user;
  },

  deleteAvatar: async () => {
    return usersClient.deleteAvatar({});
  },

  getAccountDeletionPreview: async () => {
    return usersClient.getAccountDeletionPreview({});
  },

  /** A wrong password or code is refused with PERMISSION_DENIED and leaves the session valid. */
  deleteMyAccount: async (request: MessageInitShape<typeof DeleteMyAccountRequestSchema>) => {
    return usersClient.deleteMyAccount(request, { timeoutMs: SLOW_RPC_TIMEOUT_MS });
  },
};
