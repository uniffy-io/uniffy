import { ContentType } from "@uniffy/proto/common/v1/common_pb";
import { AuditLogPanel } from "@/features/permissions";
import type { Project } from "@/features/projects/types/project";
import { Card } from "@/components/ui/card";
import { PageHeader, PageContainer } from "@/components/ui/page";

interface AuditLogSectionProps {
  project: Project;
}

export function AuditLogSection({ project }: AuditLogSectionProps) {
  return (
    <PageContainer>
      <PageHeader title="Access history" />
      <Card tone="surface" className="p-4 md:p-5">
        <AuditLogPanel contentType={ContentType.PROJECT} contentId={project.id} heading={false} />
      </Card>
    </PageContainer>
  );
}
