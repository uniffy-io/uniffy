import { useEffect, useState } from "react";
import { Plus, UsersThree } from "@phosphor-icons/react";
import { GroupKind } from "@uniffy/proto/common/v1/common_pb";
import { SettingGroupSkeleton, EmptyCard } from "@/components/ui/settings";
import { PageHeader, PageContainer } from "@/components/ui/page";
import { Button } from "@/components/ui/button";
import { Notice } from "@/components/ui/notice";
import { SearchField } from "@/components/ui/search-field";
import { TablePagination } from "@/components/ui/table-pagination";
import { useDocumentTitle } from "@/shared/hooks/useDocumentTitle";
import { useGroupMutations } from "@/features/admin/hooks/useAdminHooks";
import { useAccessGroups } from "@/features/admin/hooks/useGroupLists";
import { ACCESS_GROUPS_PAGE_SIZE } from "@/features/admin/store/groupListsThunks";
import { cn } from "@/shared/utils/cn";
import type { SerializedGroupInfo } from "@/features/admin/store/adminSlice";
import { GroupDirectoryCard } from "@/features/admin/components/groups/GroupDirectoryCard";
import { GroupMembersModal } from "@/features/admin/components/groups/GroupMembersModal";
import {
  GroupFormModal,
  type GroupFormValues,
} from "@/features/admin/components/groups/GroupFormModal";

const SEARCH_DEBOUNCE_MS = 300;

export function GroupsPage() {
  useDocumentTitle("Groups");

  const [page, setPage] = useState(0);
  const [search, setSearch] = useState("");
  const [appliedSearch, setAppliedSearch] = useState("");
  const { rows, totalCount, loaded, loading, failed, refresh } = useAccessGroups({
    page,
    search: appliedSearch,
  });
  const { create, update, remove } = useGroupMutations();
  const [editingGroup, setEditingGroup] = useState<SerializedGroupInfo | null>(null);
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [viewingMembersGroup, setViewingMembersGroup] = useState<SerializedGroupInfo | null>(null);

  useEffect(() => {
    const term = search.trim();
    if (term === appliedSearch) return;
    const timer = setTimeout(() => {
      setAppliedSearch(term);
      setPage(0);
    }, SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [search, appliedSearch]);

  const handleCreate = async (values: GroupFormValues) => {
    await create({
      name: values.name,
      description: values.description,
      kind: GroupKind.ACCESS,
      isPrivate: values.isPrivate,
    });
    refresh();
  };

  const handleUpdate = async (values: GroupFormValues) => {
    if (editingGroup) {
      await update(editingGroup.id, values);
    }
  };

  const handleDelete = async (groupId: string) => {
    await remove(groupId);
    // The next page moves up by one row, and a page can lose its last one.
    if (rows.length === 1 && page > 0) setPage(page - 1);
    else refresh();
  };

  const isEmpty = rows.length === 0;

  return (
    <PageContainer>
      <PageHeader title="Groups">
        <Button size="md" onClick={() => setShowCreateModal(true)}>
          <Plus size={16} weight="bold" />
          New group
        </Button>
      </PageHeader>

      {(totalCount > ACCESS_GROUPS_PAGE_SIZE || search || appliedSearch) && (
        <SearchField
          value={search}
          onChange={setSearch}
          placeholder="Search groups"
          containerClassName="max-w-sm"
        />
      )}

      {failed && (
        <Notice
          tone="danger"
          action={
            <Button size="sm" variant="outline" onClick={refresh}>
              Retry
            </Button>
          }
        >
          Could not load the groups.
        </Notice>
      )}

      {!loaded ? (
        !failed && <SettingGroupSkeleton rows={4} />
      ) : isEmpty && appliedSearch ? (
        <EmptyCard
          icon={<UsersThree size={40} weight="duotone" />}
          title="No groups match your search"
        />
      ) : isEmpty ? (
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
        <div
          className={cn("grid gap-4 md:grid-cols-2 transition-opacity", loading && "opacity-60")}
          aria-busy={loading}
        >
          {rows.map((group) => (
            <GroupDirectoryCard
              key={group.id}
              group={group}
              onEdit={setEditingGroup}
              onDelete={handleDelete}
              onViewMembers={setViewingMembersGroup}
            />
          ))}
        </div>
      )}

      {totalCount > ACCESS_GROUPS_PAGE_SIZE && (
        <TablePagination
          page={page}
          pageSize={ACCESS_GROUPS_PAGE_SIZE}
          totalCount={totalCount}
          onChange={setPage}
        />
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
