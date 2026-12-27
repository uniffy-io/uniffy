import { useDocumentTitle } from "@/shared/hooks/useDocumentTitle";
import { ProfilePolicySection } from "@/features/admin/components/people/ProfilePolicySection";
import { IdentitySourcesSection } from "@/features/admin/components/people/IdentitySourcesSection";
import { PageHeader, PageContainer } from "@/components/ui/page";

export function PeoplePage() {
  useDocumentTitle("Directory");

  return (
    <PageContainer>
      <PageHeader title="Directory" />

      <IdentitySourcesSection />
      <ProfilePolicySection />
    </PageContainer>
  );
}
