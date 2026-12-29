import { useEffect, useMemo } from "react";
import { useAppSelector } from "@/app/hooks";
import { useGroupsPage, useMembersPage } from "@/features/admin/hooks/useDirectory";
import { selectGroupsById, selectMembersById } from "@/features/admin/store/directoryLookupSlice";
import { requestDirectoryIds } from "@/features/admin/store/directoryLookupThunks";
import { SUBJECT_TYPE, type Subject } from "@/components/subject/types";
import { groupToSubject, memberToSubject } from "@/components/subject/utils";

const NO_SUBJECTS: Subject[] = [];

/** Resolves ids of people, groups and agents; an id nobody knows gets a truncated-id fallback Subject. */
export function useSubjectResolver(
  ids: string[],
  knownSubjects: Subject[] = NO_SUBJECTS,
): { subjects: Subject[] } {
  const currentUser = useAppSelector((state) => state.auth.user);
  const membersById = useAppSelector(selectMembersById);
  // Agents share the id space with users and appear wherever they act
  // (thread participants, channel rosters). Read-only: whichever surface owns
  // the agent list fetches it, so an id nobody loaded stays on the fallback.
  const agents = useAppSelector((state) => state.agents.agents);
  const groupsById = useAppSelector(selectGroupsById);
  const membersReady = useMembersPage();
  const groupsReady = useGroupsPage();
  const ready = membersReady && groupsReady;

  useEffect(() => {
    if (!ready) return;
    const known = new Set(knownSubjects.map((subject) => subject.id));
    const missing = (ids ?? []).filter(
      (id) =>
        id !== currentUser?.id &&
        !known.has(id) &&
        !membersById.has(id) &&
        !groupsById.has(id) &&
        !agents[id],
    );
    if (missing.length > 0) requestDirectoryIds(missing);
  }, [ready, ids, knownSubjects, currentUser?.id, membersById, groupsById, agents]);

  const subjects = useMemo(() => {
    const known = new Map(knownSubjects.map((subject) => [subject.id, subject]));
    return (ids ?? []).map((id): Subject => {
      const picked = known.get(id);
      if (picked) return picked;
      if (currentUser?.id === id) {
        return {
          id,
          type: SUBJECT_TYPE.USER,
          name: currentUser.fullName || currentUser.username,
          email: currentUser.email,
          avatarUrl: currentUser.avatarUrl || undefined,
        };
      }
      const member = membersById.get(id);
      if (member) return memberToSubject(member);
      const agent = agents[id];
      if (agent) {
        return {
          id: agent.id,
          type: SUBJECT_TYPE.AGENT,
          name: agent.name,
          avatarUrl: agent.avatarKey || undefined,
          avatarEmoji: agent.avatarEmoji || undefined,
        };
      }
      const group = groupsById.get(id);
      if (group) return groupToSubject(group);
      return {
        id,
        type: SUBJECT_TYPE.USER,
        name: id.slice(-6),
      };
    });
  }, [ids, knownSubjects, currentUser, membersById, groupsById, agents]);

  return { subjects };
}
