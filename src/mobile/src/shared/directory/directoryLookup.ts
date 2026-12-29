import { isCurrentSession, sessionGeneration } from "@core/auth/sessionScope";
import { directoryApi } from "@shared/directory/directoryApi";
import {
  groupSubject,
  memberSubject,
  type DirectorySubject,
} from "@shared/directory/directorySerializer";
import { isUuid } from "@shared/lib/uuid";

const BATCH_MS = 50;
/** The server's cap on the ids of one request. */
const MAX_IDS_PER_REQUEST = 200;

interface Waiter {
  id: string;
  resolve: (subject: DirectorySubject | null) => void;
  reject: (error: unknown) => void;
}

interface Batch {
  organizationId: string;
  session: number;
  waiters: Waiter[];
}

let collecting: Batch | null = null;

/** The ids worth a lookup: once each, without the ones already held or not ids at all. */
export function idsToLookUp(
  ids: readonly string[],
  held: ReadonlyMap<string, DirectorySubject>,
): string[] {
  return [...new Set(ids)].filter((id) => isUuid(id) && !held.has(id));
}

/**
 * One person or group by id, null for an id that is neither. Calls of the same moment share one
 * request, so a screen full of avatars costs a single round trip.
 */
export function lookUpSubject(
  organizationId: string,
  id: string,
): Promise<DirectorySubject | null> {
  const session = sessionGeneration();
  if (collecting?.organizationId !== organizationId || collecting.session !== session) {
    const batch: Batch = { organizationId, session, waiters: [] };
    collecting = batch;
    setTimeout(() => flush(batch), BATCH_MS);
  }
  const { waiters } = collecting;
  return new Promise((resolve, reject) => {
    waiters.push({ id, resolve, reject });
  });
}

function flush(batch: Batch): void {
  if (collecting === batch) collecting = null;
  for (let from = 0; from < batch.waiters.length; from += MAX_IDS_PER_REQUEST) {
    void answer(batch, batch.waiters.slice(from, from + MAX_IDS_PER_REQUEST));
  }
}

async function answer({ organizationId, session }: Batch, waiters: Waiter[]): Promise<void> {
  let open = waiters;
  const settle = (subjects: DirectorySubject[]) => {
    const found = new Map(subjects.map((subject) => [subject.id, subject]));
    for (const { id, resolve } of open) {
      const subject = found.get(id);
      if (subject) resolve(subject);
    }
    open = open.filter(({ id }) => !found.has(id));
  };
  const openIds = () => open.map(({ id }) => id);
  const pagination = { page: 1, pageSize: MAX_IDS_PER_REQUEST };

  try {
    // The person who asked signed out or switched organization: nobody waits for these names.
    if (isCurrentSession(session)) {
      const { members } = await directoryApi.listMembers({
        organizationId,
        userIds: openIds(),
        pagination,
      });
      settle(members.map(memberSubject));
    }
    if (open.length > 0 && isCurrentSession(session)) {
      const { groups } = await directoryApi.listGroups({
        organizationId,
        groupIds: openIds(),
        pagination,
      });
      settle(groups.map(groupSubject));
    }
    for (const { resolve } of open) resolve(null);
  } catch (error) {
    for (const { reject } of open) reject(error);
  }
}
