import { useEffect, useState } from "react";
import { usePermissionDefaults, getContentTypeLabel } from "@/features/admin/hooks/useAdminHooks";
import { ContentType, AccessMode } from "@uniffy/proto/common/v1/common_pb";
import { AccessModeSelector } from "@/features/permissions";
import { formatRelativeTime } from "@/shared/utils/dateFormatting";
import type { SerializedContentTypeDefaults } from "@/features/admin/store/adminSlice";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { SettingGroupSkeleton } from "@/components/ui/settings";
import { Notice } from "@/components/ui/notice";
import { PageHeader, PageContainer, PageSection } from "@/components/ui/page";

const ALL_CONTENT_TYPES = [
  ContentType.NOTE,
  ContentType.FILE,
  ContentType.PROJECT,
  ContentType.AGENT,
];

const CONTENT_TYPE_DESCRIPTIONS: Partial<Record<number, string>> = {
  [ContentType.AGENT]:
    "Controls who can use agents, not who can build them. Viewer is enough to chat. " +
    "Changes apply at once to organization agents on default permissions.",
};

interface ContentTypeCardProps {
  contentType: number;
  defaults: SerializedContentTypeDefaults | undefined;
  onUpdate: (contentType: number, updates: Partial<SerializedContentTypeDefaults>) => Promise<void>;
}

function ContentTypeCard({ contentType, defaults, onUpdate }: ContentTypeCardProps) {
  const [saving, setSaving] = useState(false);
  const description = CONTENT_TYPE_DESCRIPTIONS[contentType];

  const handleChange = async (next: { accessMode: AccessMode; baselineRole: number | null }) => {
    setSaving(true);
    try {
      await onUpdate(contentType, {
        defaultAccessMode: next.accessMode,
        defaultBaselineRole: next.baselineRole,
      });
    } finally {
      setSaving(false);
    }
  };

  const updatedIso = defaults?.updatedAt
    ? new Date(Number(defaults.updatedAt.seconds) * 1000).toISOString()
    : undefined;

  return (
    <Card tone="surface" className="p-4 md:p-5">
      <div className="mb-4 flex items-center justify-between gap-3">
        <h3 className="text-sm font-semibold text-foreground">
          {getContentTypeLabel(contentType)}
        </h3>
        {saving && (
          <div className="w-4 h-4 border-2 border-primary border-t-transparent rounded-full animate-spin" />
        )}
      </div>

      {description && (
        <p className="text-xs text-muted-foreground leading-snug mb-4">{description}</p>
      )}

      <AccessModeSelector
        value={{
          accessMode: (defaults?.defaultAccessMode ?? AccessMode.OWNER_ONLY) as AccessMode,
          baselineRole: defaults?.defaultBaselineRole ?? null,
        }}
        onChange={handleChange}
      />

      {updatedIso && (
        <p className="text-xs text-muted-foreground mt-3">
          Updated {formatRelativeTime(updatedIso)}
        </p>
      )}
    </Card>
  );
}

export function PermissionDefaultsSection() {
  const { defaults, loading, error, refresh, update, dismissError } = usePermissionDefaults();

  useEffect(() => {
    refresh();
  }, [refresh]);

  const defaultsByType = new Map(defaults.map((d) => [d.contentType, d]));

  return (
    <PageContainer>
      <PageHeader title="Default permissions" />

      {error && (
        <Notice
          tone="danger"
          action={
            <Button variant="outline" size="sm" onClick={dismissError}>
              Dismiss
            </Button>
          }
        >
          {error}
        </Notice>
      )}

      {loading ? (
        <SettingGroupSkeleton rows={4} />
      ) : (
        <PageSection title="New content in the Organization space">
          <div className="grid gap-4 md:grid-cols-2">
            {ALL_CONTENT_TYPES.map((ct) => (
              <ContentTypeCard
                key={ct}
                contentType={ct}
                defaults={defaultsByType.get(ct)}
                onUpdate={update}
              />
            ))}
          </div>
        </PageSection>
      )}
    </PageContainer>
  );
}
