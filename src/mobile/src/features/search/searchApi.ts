import { createClient } from "@connectrpc/connect";
import type { MessageInitShape } from "@bufbuild/protobuf";
import {
  SearchService,
  ResolveUrnsRequestSchema,
  SearchRequestSchema,
} from "@uniffy/proto/search/v1/search_pb";
import { transport } from "@core/api/transport";

const client = createClient(SearchService, transport);

export const searchApi = {
  search: (
    request: MessageInitShape<typeof SearchRequestSchema>,
    options?: { signal?: AbortSignal },
  ) => client.search(request, { signal: options?.signal }),

  resolveUrns: (
    request: MessageInitShape<typeof ResolveUrnsRequestSchema>,
    options?: { signal?: AbortSignal },
  ) => client.resolveUrns(request, { signal: options?.signal }),
};
