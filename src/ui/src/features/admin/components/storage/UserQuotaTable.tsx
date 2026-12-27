import { useState, useMemo } from "react";
import { PencilSimple } from "@phosphor-icons/react";
import { useAppDispatch, useAppSelector } from "@/app/hooks";
import { recalculateStorageUsage } from "@/features/admin/store/adminThunks";
import { StorageProgressBar } from "@/features/admin/components/storage/StorageProgressBar";
import { SetUserQuotaDialog } from "@/features/admin/components/storage/SetUserQuotaDialog";
import { Card } from "@/components/ui/card";
import { SearchField } from "@/components/ui/search-field";
import { PageSection } from "@/components/ui/page";
import { Button } from "@/components/ui/button";
import {
  Table,
  TableBody,
  TableCell,
  TableEmpty,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { formatFileSize } from "@/shared/utils/dateFormatting";
import { useBreakpoint } from "@/shared/hooks/useBreakpoint";
import type { SerializedStorageUsageInfo } from "@/features/admin/store/adminSlice";

type SortField = "userId" | "usedBytes" | "effectiveQuotaBytes" | "usagePercent";

export function UserQuotaTable() {
  const dispatch = useAppDispatch();
  const { isMobile } = useBreakpoint();
  const userUsageList = useAppSelector((state) => state.admin.userUsageList);
  const loading = useAppSelector((state) => state.admin.userUsageListLoading);

  const [search, setSearch] = useState("");
  const [sortField, setSortField] = useState<SortField>("usedBytes");
  const [sortDir, setSortDir] = useState<"asc" | "desc">("desc");
  const [editUser, setEditUser] = useState<string | null>(null);
  const [recalculating, setRecalculating] = useState(false);

  const filteredAndSorted = useMemo(() => {
    let list = [...userUsageList];

    if (search) {
      const q = search.toLowerCase();
      list = list.filter(
        (u) => u.displayName.toLowerCase().includes(q) || u.email.toLowerCase().includes(q),
      );
    }

    list.sort((a, b) => {
      const aVal = a[sortField] ?? 0;
      const bVal = b[sortField] ?? 0;
      if (typeof aVal === "number" && typeof bVal === "number") {
        return sortDir === "asc" ? aVal - bVal : bVal - aVal;
      }
      return 0;
    });

    return list;
  }, [userUsageList, search, sortField, sortDir]);

  function handleSort(field: SortField) {
    if (sortField === field) {
      setSortDir(sortDir === "asc" ? "desc" : "asc");
    } else {
      setSortField(field);
      setSortDir("desc");
    }
  }

  async function handleRecalculate() {
    setRecalculating(true);
    try {
      await dispatch(recalculateStorageUsage({})).unwrap();
    } finally {
      setRecalculating(false);
    }
  }

  if (loading && userUsageList.length === 0) {
    return (
      <div className="rounded-xl bg-surface shadow-edge p-6 animate-pulse">
        <div className="h-4 w-48 bg-muted rounded mb-4" />
        <div className="space-y-3">
          {[1, 2, 3].map((i) => (
            <div key={i} className="h-10 bg-muted rounded" />
          ))}
        </div>
      </div>
    );
  }

  const emptyMessage = search
    ? "No users match the search."
    : "No active members in this organization.";

  return (
    <>
      <PageSection
        title="Usage by member"
        actions={
          <>
            <SearchField
              value={search}
              onChange={setSearch}
              placeholder="Search by name or email..."
              containerClassName="w-56 sm:w-64"
            />
            <Button
              variant="outline"
              size="md"
              onClick={handleRecalculate}
              loading={recalculating}
              title="Recalculate all usage from files"
            >
              Recalculate
            </Button>
          </>
        }
      >
        {isMobile ? (
          <Card tone="surface">
            {filteredAndSorted.length === 0 ? (
              <p className="p-8 text-center text-muted-foreground text-sm">{emptyMessage}</p>
            ) : (
              <MobileCards items={filteredAndSorted} onEdit={setEditUser} />
            )}
          </Card>
        ) : (
          <DesktopTable
            items={filteredAndSorted}

            sortField={sortField}
            sortDir={sortDir}
            onSort={handleSort}
            onEdit={setEditUser}
            emptyMessage={emptyMessage}
          />
        )}
      </PageSection>

      <SetUserQuotaDialog
        open={editUser !== null}
        userId={editUser}
        onClose={() => setEditUser(null)}
      />
    </>
  );
}

function DesktopTable({
  items,
  sortField,
  sortDir,
  onSort,
  onEdit,
  emptyMessage,
}: {
  items: SerializedStorageUsageInfo[];
  sortField: SortField;
  sortDir: string;
  onSort: (field: SortField) => void;
  onEdit: (userId: string) => void;
  emptyMessage: string;
}) {
  const sortIndicator = (field: SortField) => {
    if (sortField !== field) return "";
    return sortDir === "asc" ? " ^" : " v";
  };

  return (
    <Table>
      <TableHeader>
        <TableRow hoverable={false}>
          <TableHead>User</TableHead>
          <TableHead
            align="right"
            className="cursor-pointer hover:text-foreground"
            onClick={() => onSort("usedBytes")}
          >
            Used{sortIndicator("usedBytes")}
          </TableHead>
          <TableHead
            align="right"
            className="cursor-pointer hover:text-foreground hidden lg:table-cell"
            onClick={() => onSort("effectiveQuotaBytes")}
          >
            Quota{sortIndicator("effectiveQuotaBytes")}
          </TableHead>
          <TableHead className="hidden md:table-cell">Usage</TableHead>
          <TableHead
            align="right"
            className="cursor-pointer hover:text-foreground"
            onClick={() => onSort("usagePercent")}
          >
            %{sortIndicator("usagePercent")}
          </TableHead>
          <TableHead align="right">Actions</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {items.length === 0 ? (
          <TableEmpty colSpan={6} title={emptyMessage} />
        ) : (
          items.map((usage) => {
            return (
              <TableRow key={usage.userId}>
                <TableCell>
                  <div>
                    <p className="font-medium text-foreground">{usage.displayName}</p>
                    <p className="text-xs text-muted-foreground">{usage.email}</p>
                  </div>
                </TableCell>
                <TableCell align="right" className="text-foreground">
                  {formatFileSize(usage.usedBytes)}
                </TableCell>
                <TableCell align="right" className="text-foreground hidden lg:table-cell">
                  <span className="flex items-center justify-end gap-1.5">
                    {usage.hasOverride ? (
                      usage.effectiveQuotaBytes !== null ? (
                        formatFileSize(usage.effectiveQuotaBytes)
                      ) : (
                        "Unlimited"
                      )
                    ) : (
                      <span className="text-muted-foreground">
                        Default (
                        {usage.effectiveQuotaBytes !== null
                          ? formatFileSize(usage.effectiveQuotaBytes)
                          : "Unlimited"}
                        )
                      </span>
                    )}
                    {usage.hasOverride && (
                      <span className="text-[10px] px-1.5 py-0.5 rounded-full bg-blue-100 text-blue-800 dark:bg-blue-900/30 dark:text-blue-400">
                        Custom
                      </span>
                    )}
                  </span>
                </TableCell>
                <TableCell className="hidden md:table-cell">
                  <StorageProgressBar
                    usedBytes={usage.usedBytes}
                    quotaBytes={usage.effectiveQuotaBytes}
                    showLabels={false}
                    size="sm"
                  />
                </TableCell>
                <TableCell align="right" className="text-foreground">
                  {usage.effectiveQuotaBytes !== null ? `${usage.usagePercent.toFixed(1)}%` : "-"}
                </TableCell>
                <TableCell align="right">
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => onEdit(usage.userId)}
                    title="Set quota override"
                  >
                    <PencilSimple size={16} weight="duotone" />
                  </Button>
                </TableCell>
              </TableRow>
            );
          })
        )}
      </TableBody>
    </Table>
  );
}

function MobileCards({
  items,
  onEdit,
}: {
  items: SerializedStorageUsageInfo[];
  onEdit: (userId: string) => void;
}) {
  return (
    <div className="divide-y divide-border">
      {items.map((usage) => {
        return (
          <div key={usage.userId} className="p-4">
            <div className="flex items-center justify-between mb-2">
              <div>
                <p className="font-medium text-foreground text-sm">{usage.displayName}</p>
                <p className="text-xs text-muted-foreground">{usage.email}</p>
              </div>
              <Button variant="ghost" size="sm" onClick={() => onEdit(usage.userId)}>
                <PencilSimple size={16} weight="duotone" />
              </Button>
            </div>
            <StorageProgressBar
              usedBytes={usage.usedBytes}
              quotaBytes={usage.effectiveQuotaBytes}
              showLabels={true}
              size="sm"
            />
            {usage.hasOverride && (
              <span className="mt-1 inline-block text-[10px] px-1.5 py-0.5 rounded-full bg-blue-100 text-blue-800 dark:bg-blue-900/30 dark:text-blue-400">
                Custom quota
              </span>
            )}
          </div>
        );
      })}
    </div>
  );
}
