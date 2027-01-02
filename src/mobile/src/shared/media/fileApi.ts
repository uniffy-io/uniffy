import { createClient } from "@connectrpc/connect";
import type { MessageInitShape } from "@bufbuild/protobuf";
import { FilesService } from "@uniffy/proto/files/v1/files_pb";
import type { GetFileRequestSchema } from "@uniffy/proto/files/v1/files_pb";
import { transport } from "@core/api/transport";

const client = createClient(FilesService, transport);

export const getFile = (request: MessageInitShape<typeof GetFileRequestSchema>) =>
  client.getFile(request);
