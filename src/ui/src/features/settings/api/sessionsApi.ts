import { createClient } from "@connectrpc/connect";
import { SLOW_RPC_TIMEOUT_MS, unaryTransport } from "@/config/api";
import { AuthService } from "@uniffy/proto/auth/v1/auth_pb";

const client = createClient(AuthService, unaryTransport);

export const sessionsApi = {
  listSessions: () => client.listSessions({}),
  revokeSession: (sessionId: string) => client.revokeSession({ sessionId }),
  // An answer given up on would leave this browser without the seed that keeps its data.
  revokeOtherSessions: () => client.revokeOtherSessions({}, { timeoutMs: SLOW_RPC_TIMEOUT_MS }),
};
