import { ContentType } from "@uniffy/proto/common/v1/common_pb";
import { AccessPolicyPanel } from "@/features/permissions";
import type { Project } from "@/features/projects/types/project";
import { PageHeader, PageContainer } from "@/components/ui/page";

interface MembersSectionProps {
  project: Project;
}

export function MembersSection({ project }: MembersSectionProps) {
  return (
    <PageContainer>
      <PageHeader title="Access & members" />
      <AccessPolicyPanel
        contentType={ContentType.PROJECT}
        contentId={project.id}
        contentTitle={project.name}
        explicitUserRole={project.userRole}
        showAuditLink
        tone="surface"
      />
    </PageContainer>
  );
}
