import { useQuery } from "@tanstack/react-query";
import { UrnAvailability } from "@uniffy/proto/search/v1/search_pb";
import { useAuth } from "@core/providers/AuthContext";
import { resolveUrns } from "@shared/mentions/mentionApi";

const STALE_MS = 5 * 60_000;
const NO_NAMES: Record<string, string> = {};

const urnOf = (id: string) => `urn:uniffy:content:NOTE:${id}`;

/** Names of note folders by id. A folder the reader may not see has none. */
export function useFolderNames(folderIds: readonly string[]): Record<string, string> {
  const { organizationId } = useAuth();
  const ids = [...new Set(folderIds)].sort();
  const query = useQuery({
    queryKey: ["note-folder-names", organizationId, ids],
    enabled: !!organizationId && ids.length > 0,
    staleTime: STALE_MS,
    queryFn: async ({ signal }) => {
      const { resolved } = await resolveUrns(
        { organizationId: organizationId!, urns: ids.map(urnOf) },
        { signal },
      );
      return Object.fromEntries(
        ids.flatMap((id) => {
          const meta = resolved[urnOf(id)];
          return meta?.availability === UrnAvailability.AVAILABLE ? [[id, meta.title]] : [];
        }),
      );
    },
  });
  return query.data ?? NO_NAMES;
}
