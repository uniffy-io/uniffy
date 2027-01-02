import { createClient } from "@connectrpc/connect";
import type { MessageInitShape } from "@bufbuild/protobuf";
import { SearchService } from "@uniffy/proto/search/v1/search_pb";
import type { ResolveUrnsRequestSchema } from "@uniffy/proto/search/v1/search_pb";
import { transport } from "@core/api/transport";

const client = createClient(SearchService, transport);

/** Names, facts and access of up to 100 items by their reference. */
export const resolveUrns = (
  request: MessageInitShape<typeof ResolveUrnsRequestSchema>,
  options?: { signal?: AbortSignal },
) => client.resolveUrns(request, { signal: options?.signal });
