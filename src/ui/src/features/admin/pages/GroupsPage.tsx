import { useEffect, useMemo, useState } from "react";
import { Plus, UsersThree } from "@phosphor-icons/react";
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
  GroupFormModal,
  type GroupFormValues,
} from "@/features/admin/components/groups/GroupFormModal";

export function GroupsPage() {
  useDocumentTitle("Groups");

  const { groups, loading, refresh, create, update, remove } = useGroups();
  const [editingGroup, setEditingGroup] = useState<SerializedGroupInfo | null>(null);
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [viewingMembersGroup, setViewingMembersGroup] = useState<SerializedGroupInfo | null>(null);

  useEffect(() => {
    refresh({ includePrivate: true });
  }, [refresh]);

  const accessGroups = useMemo(
    () => groups.filter((group) => group.kind === GroupKind.ACCESS),
    [groups],
  );

  const handleCreate = async (values: GroupFormValues) => {
    await create({
      name: values.name,
      description: values.description,
      kind: GroupKind.ACCESS,
      isPrivate: values.isPrivate,
    });
  };

  const handleUpdate = async (values: GroupFormValues) => {
    if (editingGroup) {
      await update(editingGroup.id, values);
    }
  };

  return (
    <PageContainer>
      <PageHeader title="Groups">
        <Button size="md" onClick={() => setShowCreateModal(true)}>
          <Plus size={16} weight="bold" />
          New group
        </Button>
      </PageHeader>

      {loading ? (
        <SettingGroupSkeleton rows={4} />
      ) : accessGroups.length === 0 ? (
        <EmptyCard
          icon={<UsersThree size={40} weight="duotone" />}
          title="No groups yet"
          description="Create a group to share content with many members at once."
          action={
            <Button size="md" onClick={() => setShowCreateModal(true)}>
              <Plus size={16} weight="bold" />
              New group
            </Button>
          }
        />
      ) : (
        <div className="grid gap-4 md:grid-cols-2">
          {accessGroups.map((group) => (
            <GroupDirectoryCard
              key={group.id}
              group={group}
              onEdit={setEditingGroup}
              onDelete={remove}
              onViewMembers={setViewingMembersGroup}
            />
          ))}
        </div>
      )}

      {showCreateModal && (
        <GroupFormModal onSave={handleCreate} onClose={() => setShowCreateModal(false)} />
      )}

      {editingGroup && (
        <GroupFormModal
          group={editingGroup}
          onSave={handleUpdate}
          onClose={() => setEditingGroup(null)}
        />
      )}

      {viewingMembersGroup && (
        <GroupMembersModal
          group={viewingMembersGroup}
          onClose={() => setViewingMembersGroup(null)}
        />
      )}
    </PageContainer>
  );
}
