import { useEffect, useMemo } from "react";
import { createSelector } from "@reduxjs/toolkit";
import type { RootState } from "@/app/store";
import { useAppSelector, useAppDispatch } from "@/app/hooks";
import { fetchMembers, fetchGroups } from "@/features/admin/store/adminThunks";
import type { SerializedMemberInfo, SerializedGroupInfo } from "@/features/admin/store/adminSlice";
import { SUBJECT_TYPE, type Subject } from "@/components/subject/types";
import { subjectKindFromGroupKind } from "@/components/subject/utils";

// A page can mount dozens of resolvers in one commit; their effects all see
// pre-dispatch flags, so without a module-level latch each one fires its own
// directory fetch.
let membersRequestInFlight = false;
let groupsRequestInFlight = false;

const NO_SUBJECTS: Subject[] = [];

// Every avatar on a page runs this hook, so the directory maps are built once and shared.
const selectMembersById = createSelector(
  [(state: RootState) => state.admin.members as SerializedMemberInfo[]],
  (members) => new Map(members.map((member) => [member.userId, member])),
);

const selectGroupsById = createSelector(
  [(state: RootState) => state.admin.groups as SerializedGroupInfo[]],
  (groups) => new Map(groups.map((group) => [group.id, group])),
);

/** Resolves IDs against admin.members/groups/agents; unresolved IDs get a truncated-ID fallback Subject. */
export function useSubjectResolver(
  ids: string[],
  knownSubjects: Subject[] = NO_SUBJECTS,
): {
  subjects: Subject[];
  loading: boolean;
} {
  const dispatch = useAppDispatch();
  const currentUser = useAppSelector((state) => state.auth.user);
  const organizationId = useAppSelector((state) => state.auth.currentOrganizationId);
  const membersById = useAppSelector(selectMembersById);
  const membersLoading = useAppSelector((state) => state.admin.membersLoading);
  const membersFetched = useAppSelector((state) => state.admin.membersFetched);
  // Agents share the id space with users and appear wherever they act
  // (thread participants, channel rosters). Read-only: whichever surface owns
  // the agent list fetches it, so an id nobody loaded stays on the fallback.
  const agents = useAppSelector((state) => state.agents.agents);
  const groupsById = useAppSelector(selectGroupsById);
  const groupsLoading = useAppSelector((state) => state.admin.groupsLoading);
  const groupsFetched = useAppSelector((state) => state.admin.groupsFetched);

  useEffect(() => {
    // No org context (pure platform operator): there is no directory to
    // resolve against, so IDs stay on the fallback Subject.
    if (!organizationId || membersFetched || membersLoading || membersRequestInFlight) {
      return;
    }
    membersRequestInFlight = true;
    void dispatch(fetchMembers()).finally(() => {
      membersRequestInFlight = false;
    });
  }, [dispatch, organizationId, membersFetched, membersLoading]);

  useEffect(() => {
    if (!organizationId || groupsFetched || groupsLoading || groupsRequestInFlight) {
      return;
    }
    groupsRequestInFlight = true;
    void dispatch(fetchGroups({})).finally(() => {
      groupsRequestInFlight = false;
    });
  }, [dispatch, organizationId, groupsFetched, groupsLoading]);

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
      if (member) {
        return {
          id: member.userId,
          type: SUBJECT_TYPE.USER,
          name: member.displayName,
          email: member.email,
          avatarUrl: member.avatarUrl || undefined,
        };
      }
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
      if (group) {
        return {
          id: group.id,
          type: SUBJECT_TYPE.GROUP,
          name: group.name,
          memberCount: group.memberCount,
          kind: subjectKindFromGroupKind(group.kind),
          isPrivate: group.isPrivate || undefined,
        };
      }
      return {
        id,
        type: SUBJECT_TYPE.USER,
        name: id.slice(-6),
      };
    });
  }, [ids, knownSubjects, currentUser, membersById, groupsById, agents]);

  return { subjects, loading: membersLoading || groupsLoading };
}
