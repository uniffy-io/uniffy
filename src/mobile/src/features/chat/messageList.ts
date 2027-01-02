import type { QueryClient, QueryKey } from "@tanstack/react-query";
import { isUnanswered } from "@core/api/appQueryClient";
import type { SerializedMessage } from "@features/chat/chatSerializer";

/** Whether the messages the server holds are in the list, and not only own ones. */
export function hasHistory(client: QueryClient, key: QueryKey): boolean {
  const query = client.getQueryCache().find({ queryKey: key, exact: true });
  return !!query && !isUnanswered(query);
}

/**
 * Changes the rows of a conversation or thread from the phone. Until the server has answered, the
 * list keeps the date 0, which tells the screen that earlier messages are still missing.
 */
export function changeMessages(
  client: QueryClient,
  key: QueryKey,
  change: (rows: SerializedMessage[] | undefined) => SerializedMessage[] | undefined,
): void {
  client.setQueryData<SerializedMessage[]>(
    key,
    change,
    hasHistory(client, key) ? undefined : { updatedAt: 0 },
  );
}

/** Rows that stay when an answer lands: unsent ones, and all that came before the first answer. */
export function rowsToKeep(client: QueryClient, key: QueryKey): SerializedMessage[] {
  const rows = client.getQueryData<SerializedMessage[]>(key) ?? [];
  return hasHistory(client, key) ? rows.filter((row) => row.metadata.optimistic === "1") : rows;
}
