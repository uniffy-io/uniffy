import { createClient } from "@connectrpc/connect";
import type { MessageInitShape } from "@bufbuild/protobuf";
import { SearchService, SearchRequestSchema } from "@uniffy/proto/search/v1/search_pb";
import { transport } from "@core/api/transport";

const client = createClient(SearchService, transport);

export const searchApi = {
  search: (
    request: MessageInitShape<typeof SearchRequestSchema>,
    options?: { signal?: AbortSignal },
  ) => client.search(request, { signal: options?.signal }),
};
