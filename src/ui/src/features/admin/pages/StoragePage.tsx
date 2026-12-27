import { useEffect } from "react";
import { useAppDispatch } from "@/app/hooks";
import { useDocumentTitle } from "@/shared/hooks/useDocumentTitle";
import {
  fetchOrgStorageQuota,
  fetchOrgStorageUsage,
  fetchUserStorageQuotaOverrides,
} from "@/features/admin/store/adminThunks";
import { OrgQuotaSection } from "@/features/admin/components/storage/OrgQuotaSection";
import { VersionRetentionSection } from "@/features/admin/components/storage/VersionRetentionSection";
import { UserQuotaTable } from "@/features/admin/components/storage/UserQuotaTable";
import { PageHeader, PageContainer } from "@/components/ui/page";

export function StoragePage() {
  useDocumentTitle("Storage");
  const dispatch = useAppDispatch();

  useEffect(() => {
    dispatch(fetchOrgStorageQuota());
    dispatch(fetchOrgStorageUsage());
    dispatch(fetchUserStorageQuotaOverrides());
  }, [dispatch]);

  return (
    <PageContainer>
      <PageHeader title="Storage" />

      <OrgQuotaSection />
      <VersionRetentionSection />
      <UserQuotaTable />
    </PageContainer>
  );
}
