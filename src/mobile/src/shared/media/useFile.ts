import { queryOptions, useQuery } from "@tanstack/react-query";
import { useAuth } from "@core/providers/AuthContext";
import { getFile } from "@shared/media/fileApi";
import { fileToPlain } from "@shared/media/serializedFile";

export const fileOptions = (organizationId: string | null | undefined, fileId?: string) =>
  queryOptions({
    queryKey: ["file", organizationId, fileId],
    queryFn: async () => {
      const response = await getFile({ fileId: fileId!, organizationId: organizationId! });
      if (!response.file) throw new Error("File not found");
      return fileToPlain(response.file);
    },
    enabled: !!organizationId && !!fileId,
  });

/** One file with its facts. A text and the page of the file share the answer. */
export function useFile(fileId: string | undefined) {
  const { organizationId } = useAuth();
  return useQuery(fileOptions(organizationId, fileId));
}
