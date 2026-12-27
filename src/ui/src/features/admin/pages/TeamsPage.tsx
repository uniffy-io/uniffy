import { useEffect, useMemo, useState } from "react";
import { Plus, TreeStructure } from "@phosphor-icons/react";
import { GroupKind } from "@uniffy/proto/common/v1/common_pb";
import { SettingGroupSkeleton, EmptyCard } from "@/components/ui/settings";
import { PageHeader, PageContainer } from "@/components/ui/page";
import { Button } from "@/components/ui/button";
import { useDocumentTitle } from "@/shared/hooks/useDocumentTitle";
import { useGroups } from "@/features/admin/hooks/useAdminHooks";
import type { SerializedGroupInfo } from "@/features/admin/store/adminSlice";
import { GroupDirectoryCard } from "@/features/admin/components/groups/GroupDirectoryCard";
import { GroupMembersModal } from "@/features/admin/components/groups/GroupMembersModal";
import {
  TeamFormModal,
  type TeamFormValues,
} from "@/features/admin/components/groups/TeamFormModal";
import { flattenTeamTree } from "@/features/admin/components/groups/teamTree";

export function TeamsPage() {
  useDocumentTitle("Teams");

  const { groups, loading, refresh, create, update, remove } = useGroups();
  const [editingTeam, setEditingTeam] = useState<SerializedGroupInfo | null>(null);
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [viewingMembersTeam, setViewingMembersTeam] = useState<SerializedGroupInfo | null>(null);

  useEffect(() => {
    refresh({ includePrivate: true });
  }, [refresh]);

  const teams = useMemo(() => groups.filter((group) => group.kind === GroupKind.TEAM), [groups]);
  const namesById = useMemo(() => new Map(teams.map((team) => [team.id, team.name])), [teams]);
  const rows = useMemo(() => flattenTeamTree(teams), [teams]);

  const handleCreate = async (values: TeamFormValues) => {
    await create({
      name: values.name,
      description: values.description,
      kind: GroupKind.TEAM,
      leadUserId: values.leadUserId,
      parentGroupId: values.parentGroupId,
    });
  };

  const handleUpdate = async (values: TeamFormValues) => {
    if (editingTeam) {
      await update(editingTeam.id, values);
    }
  };

  return (
    <PageContainer>
      <PageHeader title="Teams">
        <Button size="md" onClick={() => setShowCreateModal(true)}>
          <Plus size={16} weight="bold" />
          New team
        </Button>
      </PageHeader>

      {loading ? (
        <SettingGroupSkeleton rows={4} />
      ) : teams.length === 0 ? (
        <EmptyCard
          icon={<TreeStructure size={40} weight="duotone" />}
          title="No teams yet"
          description="Create one to start building the org chart."
          action={
            <Button size="md" onClick={() => setShowCreateModal(true)}>
              <Plus size={16} weight="bold" />
              New team
            </Button>
          }
        />
      ) : (
        <div className="space-y-2">
          {rows.map(({ team, depth }) => (
            <div key={team.id} style={{ paddingLeft: Math.min(depth, 6) * 20 }}>
              <GroupDirectoryCard
                group={team}
                parentName={team.parentGroupId ? namesById.get(team.parentGroupId) : undefined}
                onEdit={setEditingTeam}
                onDelete={remove}
                onViewMembers={setViewingMembersTeam}
              />
            </div>
          ))}
        </div>
      )}

      {showCreateModal && (
        <TeamFormModal
          allTeams={teams}
          onSave={handleCreate}
          onClose={() => setShowCreateModal(false)}
        />
      )}

      {editingTeam && (
        <TeamFormModal
          team={editingTeam}
          allTeams={teams}
          onSave={handleUpdate}
          onClose={() => setEditingTeam(null)}
        />
      )}

      {viewingMembersTeam && (
        <GroupMembersModal group={viewingMembersTeam} onClose={() => setViewingMembersTeam(null)} />
      )}
    </PageContainer>
  );
}
