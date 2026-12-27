import { UsageView } from "@/features/agents/components/views/UsageView";
import { MemorySharingToggle } from "@/features/agents/components/memory/MemorySharingToggle";
import { PersonalMemorySection } from "@/features/agents/components/memory/PersonalMemorySection";
import { UsageScope } from "@uniffy/proto/agents/v1/runtime_pb";
import { PageHeader, PageContainer, PageSection } from "@/components/ui/page";

export function AgentsSection() {
  return (
    <PageContainer>
      <PageHeader title="Agents" />

      <PageSection title="Agent memory">
        <MemorySharingToggle />
        <PersonalMemorySection />
      </PageSection>

      <UsageView scope={UsageScope.PERSONAL} />
    </PageContainer>
  );
}
